package app.onyx.tor

import app.onyx.tor.e2ee.E2ee
import app.onyx.tor.identity.IdentityCard
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * RPC nativo com o supernó (mesmo protocolo do JS: {"t":"rpc"} → {"t":"rpc-r"}), sobre a sessão
 * autenticada do PeerHub. Ids de requisição com prefixo "n-" são deste cliente; o resto vai ao JS.
 * Chamadas BLOQUEIAM — use só fora das threads de rede/cripto.
 */
internal class SupernodeLink(
  private val hub: () -> PeerHub?,
  /** (onion, raiz do supernó) ou null se não configurado. */
  private val target: () -> Pair<String, String>?,
) {
  private val pending = ConcurrentHashMap<String, CompletableFuture<JSONObject>>()
  private val counter = AtomicLong()

  val configured: Boolean get() = target() != null
  fun isSupernode(root: String?): Boolean = root != null && target()?.second == root

  /** Retorna `result` (pode ser null, ex.: keys.get sem pacotes). Lança em erro/timeout. */
  fun call(op: String, args: JSONObject = JSONObject(), timeoutMs: Long = 120_000): JSONObject? {
    val (onion, root) = target() ?: throw IllegalStateException("supernó não configurado")
    val h = hub() ?: throw IllegalStateException("nó não está pronto")
    val rid = "n-${counter.incrementAndGet()}"
    val f = CompletableFuture<JSONObject>()
    pending[rid] = f
    try {
      h.sendFrame(root, onion, JSONObject().put("t", "rpc").put("rid", rid).put("op", op).put("args", args).toString())
      val r = try {
        f.get(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (e: java.util.concurrent.TimeoutException) {
        throw IllegalStateException("supernó não respondeu a tempo")
      } catch (e: java.util.concurrent.ExecutionException) {
        throw IllegalStateException(e.cause?.message ?: "supernó indisponível")
      }
      if (!r.optBoolean("ok")) throw IllegalStateException(r.optString("error", "erro no supernó"))
      return r.optJSONObject("result")
    } finally {
      pending.remove(rid)
    }
  }

  /** true se o frame era uma resposta para este cliente (não repassar ao JS). */
  fun onFrame(root: String, frame: JSONObject): Boolean {
    if (!isSupernode(root) || frame.optString("t") != "rpc-r") return false
    val rid = frame.optString("rid")
    if (!rid.startsWith("n-")) return false
    pending.remove(rid)?.complete(frame)
    return true
  }

  fun failAll(reason: String) {
    pending.values.forEach { it.completeExceptionally(IllegalStateException(reason)) }
    pending.clear()
  }
}


/**
 * Mailbox (ADR 0016 e 0018): supernó + caixas em amigos.
 *  - deposita mensagens que não chegaram direto: cifra UMA vez e replica no supernó e nas caixas do
 *    destinatário (selado para ele); basta um depósito dar certo;
 *  - busca a própria caixa no supernó (60 s) e nas caixas em amigos (3 min), decifra, avisa a UI e confirma;
 *  - devolve recibos de entrega ("rcpt") pelas mailboxes do remetente;
 *  - publica pacotes de chaves no supernó para quem quiser iniciar conversa com este aparelho offline.
 */
internal class MailboxService(
  private val link: SupernodeLink,
  private val e2ee: () -> E2ee,
  private val me: LocalIdentity,
  private val hub: () -> PeerHub?,
  private val registryKey: () -> String?,
  private val events: PeerEvents,
  private val contacts: ContactMailboxes,
  private val client: MailboxClient,
  /** Guardada em pelo menos uma mailbox; `detail` diz onde (ex.: "no supernó + 2 amigos"). */
  private val onStored: (root: String, ids: List<String>, detail: String) -> Unit,
  /** Nenhum depósito deu certo: a mensagem continua na fila de saída. */
  private val onDepositFailed: (root: String, ids: List<String>, reason: String) -> Unit,
  private val myRoot: () -> String,
) {
  private val exec = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "onyx-mailbox") }
  /** Depósitos/buscas em paralelo (cada conexão a um .onion pode levar dezenas de segundos). */
  private val pool = Executors.newFixedThreadPool(4) { r -> Thread(r, "onyx-mailbox-io") }
  private val tasks = mutableListOf<ScheduledFuture<*>>()
  private val seen = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

  fun start() {
    tasks += exec.scheduleWithFixedDelay({ safely("busca da caixa") { fetchAll() } }, 3, FETCH_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({ safely("busca nas caixas de amigos") { fetchContactBoxes() } }, 20, CONTACT_FETCH_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({ safely("publicação de chaves") { publishKeys() } }, 10, KEYS_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({
      safely("limpeza da mailbox") {
        val n = contacts.host.cleanup()
        if (n > 0) events.log("$n envelope(s) vencido(s) apagado(s) da mailbox de amigos")
      }
    }, 60, 3600, TimeUnit.SECONDS)
  }

  fun stop() {
    tasks.forEach { it.cancel(false) }
    tasks.clear()
    exec.shutdownNow()
    pool.shutdownNow()
    client.shutdown()
  }

  fun fetchSoon() = exec.execute {
    safely("busca da caixa") { fetchAll() }
    safely("busca nas caixas de amigos") { fetchContactBoxes() }
  }

  /** Há onde depositar para `root`? (supernó configurado ou caixas dele em amigos) */
  fun canDeposit(root: String) = link.configured || contacts.boxesOf(root).isNotEmpty()

  /** Mensagens (id, texto plano já serializado) que não chegaram direto ao destinatário. */
  fun deposit(root: String, msgs: List<Pair<String, ByteArray>>, reason: String) = exec.execute {
    val failed = mutableListOf<String>()
    var lastError = ""
    for ((id, plain) in msgs) {
      try {
        ensureSession(root)
        val env = MailboxEnvelope.seal(e2ee(), root, id, plain, { me.card().encode() }, me::signWithDevice)
        val (supernode, friends, error) = putEverywhere(root, id, env)
        if (supernode || friends > 0) {
          val detail = storedDetail(supernode, friends)
          events.log("mensagem ${id.take(8)} guardada ($detail) para ${root.take(8)}…")
          onStored(root, listOf(id), detail)
        } else {
          lastError = error
          failed += id
        }
      } catch (e: Exception) {
        lastError = e.message ?: e.javaClass.simpleName
        failed += id
      }
    }
    if (failed.isNotEmpty()) onDepositFailed(root, failed, "$reason; mailbox: $lastError")
  }

  /**
   * Deposita o MESMO envelope no supernó e em todas as caixas do destinatário, em paralelo.
   * Retorna (supernó ok, quantas caixas de amigos ok, último erro).
   */
  private fun putEverywhere(root: String, id: String, env: String): Triple<Boolean, Int, String> {
    var lastError = "nenhuma mailbox disponível"
    val sn = if (link.configured) pool.submit<Boolean> {
      link.call("mbox.put", JSONObject().put("to", root).put("id", id).put("env", env))
      true
    } else null
    val boxes = contacts.boxesOf(root).map { b ->
      pool.submit<Boolean> {
        val blob = BlobSeal.seal(b.seal, root, env)
        client.session(b.onion) { call ->
          call(JSONObject().put("t", "put").put("box", b.box).put("dep", b.dep).put("id", id).put("blob", blob))
        }
        true
      }
    }
    fun ok(f: Future<Boolean>?): Boolean = try {
      f?.get(PUT_TIMEOUT_S, TimeUnit.SECONDS) ?: false
    } catch (e: Exception) {
      f?.cancel(true)
      val cause = if (e is java.util.concurrent.ExecutionException) e.cause ?: e else e
      lastError = cause.message ?: cause.javaClass.simpleName
      false
    }
    val snOk = ok(sn)
    val n = boxes.count { ok(it) }
    return Triple(snOk, n, lastError)
  }

  private fun ensureSession(root: String) {
    val e = e2ee()
    if (e.hasSession(root)) return
    if (!link.configured) throw IllegalStateException("sem sessão cifrada e sem supernó para buscar as chaves")
    val r = link.call("keys.get", JSONObject().put("root", root))
      ?: throw IllegalStateException("o destinatário ainda não publicou chaves no supernó")
    e.processBundle(root, MailboxEnvelope.verifyKeyRecord(root, r.getString("bundle")))
    events.onE2ee(root, "ready", "sessão criada pelo supernó")
  }

  private fun fetchAll() {
    if (!link.configured || hub() == null) return
    repeat(MAX_FETCH_ROUNDS) {
      val r = link.call("mbox.fetch", JSONObject().put("limit", 50)) ?: return
      val list = r.optJSONArray("envelopes") ?: return
      if (list.length() == 0) return
      val done = JSONArray()
      val receipts = LinkedHashMap<String, MutableList<String>>()
      for (i in 0 until list.length()) {
        val item = list.getJSONObject(i)
        val from = item.getString("from")
        openSafely(from) { handle(from, item.getString("env"), receipts) }
        done.put(item.getString("id")) // sucesso ou falha permanente: some da caixa
      }
      link.call("mbox.ack", JSONObject().put("ids", done))
      receipts.forEach { (to, ids) -> sendReceipt(to, ids) }
      if (list.length() < 50) return
    }
  }

  /** Busca nas caixas que amigos me concederam (ADR 0018). */
  private fun fetchContactBoxes() {
    if (hub() == null) return
    val mine = contacts.myBoxes()
    if (mine.isEmpty()) return
    val keys = contacts.sealKeys()
    val owner = myRoot()
    val receipts = LinkedHashMap<String, MutableList<String>>()
    val jobs = mine.map { b ->
      b to pool.submit<Unit> {
        client.session(b.onion) { call ->
          for (round in 0 until MAX_FETCH_ROUNDS) {
            val r = call(JSONObject().put("t", "fetch").put("box", b.box).put("key", b.fetch).put("limit", 50))
            val items = r.optJSONArray("items") ?: break
            if (items.length() == 0) break
            val done = JSONArray()
            for (i in 0 until items.length()) {
              val item = items.getJSONObject(i)
              val blob = item.getString("blob")
              // O remetente é o amigo cuja chave de selo abre o depósito (nunca um "from" declarado).
              val opened = keys.firstNotNullOfOrNull { (friend, k) -> BlobSeal.open(k, owner, blob)?.let { friend to it } }
              if (opened == null) {
                events.log("depósito na caixa de ${b.host.take(8)}… sem remetente válido — descartado")
              } else {
                openSafely(opened.first) { synchronized(receipts) { handle(opened.first, opened.second, receipts) } }
              }
              done.put(item.getString("id"))
            }
            call(JSONObject().put("t", "ack").put("box", b.box).put("key", b.fetch).put("ids", done))
            if (!r.optBoolean("more")) break
          }
        }
      }
    }
    for ((b, f) in jobs) {
      try {
        f.get(FETCH_TIMEOUT_S, TimeUnit.SECONDS)
        contacts.reportFetch(b, null, refused = false)
      } catch (e: Exception) {
        f.cancel(true)
        val cause = if (e is java.util.concurrent.ExecutionException) e.cause ?: e else e
        contacts.reportFetch(b, cause.message ?: cause.javaClass.simpleName, refused = cause is MailboxRefused)
      }
    }
    receipts.forEach { (to, ids) -> sendReceipt(to, ids) }
  }

  private inline fun openSafely(from: String, block: () -> Unit) {
    try {
      block()
    } catch (e: org.signal.libsignal.protocol.DuplicateMessageException) {
      // já processada antes (outra cópia, ou o ack não chegou) — só confirmar de novo
    } catch (e: Exception) {
      events.log("envelope de ${from.take(8)}… descartado: ${e.javaClass.simpleName} ${e.message ?: ""}")
    }
  }

  private fun handle(from: String, envText: String, receipts: MutableMap<String, MutableList<String>>) {
    val opened = MailboxEnvelope.open(e2ee(), from, envText)
    val body = JSONObject(String(opened.plaintext, Charsets.UTF_8))
    val kind = body.optString("k")
    if (kind == "rcpt") {
      val ids = body.optJSONArray("ids") ?: JSONArray()
      for (i in 0 until ids.length()) events.onDelivered(from, ids.getString(i), -1)
      return
    }
    receipts.getOrPut(from) { mutableListOf() } += opened.id
    if (!remember(opened.id)) return
    events.onE2ee(from, "ready", null)
    if (kind.isNotEmpty()) { events.onControl(from, body); return }
    val c = opened.card
    val peer = PeerId(from, c?.onion ?: "", c?.name ?: "", c?.device ?: "", c?.let { IdentityCard.verifiedUsername(it, registryKey()) })
    events.onInboundMessage(peer, opened.id, body.optString("text").take(Wire.MAX_TEXT_CHARS), body.optLong("ts"))
  }

  private fun sendReceipt(to: String, ids: List<String>) {
    try {
      if (!canDeposit(to)) return
      val plain = JSONObject().put("k", "rcpt").put("ids", JSONArray(ids)).put("ts", System.currentTimeMillis())
        .toString().toByteArray(Charsets.UTF_8)
      val id = "r-" + UUID.randomUUID().toString()
      val env = MailboxEnvelope.seal(e2ee(), to, id, plain, { me.card().encode() }, me::signWithDevice)
      val (sn, n, err) = putEverywhere(to, id, env)
      if (!sn && n == 0) events.log("recibo de entrega não enviado: $err")
    } catch (e: Exception) {
      events.log("recibo de entrega não enviado: ${e.message}")
    }
  }

  private fun publishKeys() {
    if (!link.configured || hub() == null) return
    val count = link.call("keys.count")?.optInt("count") ?: return
    if (count >= MIN_PUBLISHED) return
    val e = e2ee()
    val card = me.card().encode()
    val bundles = JSONArray()
    e.publishBundles(PUBLISH_BATCH).forEach { (kid, b) ->
      bundles.put(JSONObject().put("kid", kid).put("bundle", MailboxEnvelope.keyRecord(b, card, me::signWithDevice)))
    }
    val fallback = MailboxEnvelope.keyRecord(e.fallbackBundle(), card, me::signWithDevice)
    link.call("keys.put", JSONObject().put("bundles", bundles).put("fallback", fallback))
    events.log("$PUBLISH_BATCH pacote(s) de chaves publicados no supernó")
  }

  private fun remember(id: String): Boolean {
    hub()?.let { return it.remember(id) }
    synchronized(seen) {
      if (!seen.add(id)) return false
      if (seen.size > 2000) seen.iterator().let { it.next(); it.remove() }
      return true
    }
  }

  private inline fun safely(what: String, block: () -> Unit) {
    try {
      block()
    } catch (e: Exception) {
      events.log("mailbox — $what: ${e.message ?: e.javaClass.simpleName}")
    }
  }

  companion object {
    const val FETCH_EVERY_S = 60L
    const val CONTACT_FETCH_EVERY_S = 180L
    const val KEYS_EVERY_S = 30 * 60L
    const val MIN_PUBLISHED = 20
    const val PUBLISH_BATCH = 25
    const val MAX_FETCH_ROUNDS = 5
    const val PUT_TIMEOUT_S = 150L
    const val FETCH_TIMEOUT_S = 240L

    /** Texto do estado "guardada" na conversa. */
    fun storedDetail(supernode: Boolean, friends: Int): String {
      val f = if (friends > 0) "$friends amigo${if (friends > 1) "s" else ""}" else null
      return when {
        supernode && f != null -> "no supernó + $f"
        supernode -> "no supernó"
        else -> "em $f"
      }
    }
  }
}
