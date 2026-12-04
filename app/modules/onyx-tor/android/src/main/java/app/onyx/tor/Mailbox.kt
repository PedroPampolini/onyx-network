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
 * RPC nativo com supernós ({"t":"rpc"} → {"t":"rpc-r"}) sobre a sessão AUTENTICADA do PeerHub: o supernó sabe
 * qual raiz está falando (é assim que só o dono retira a própria caixa). Serve para QUALQUER supernó da rede —
 * não existe mais um supernó fixo (ADR 0023). Ids de requisição com prefixo "n-" são deste cliente.
 * Chamadas BLOQUEIAM — use só fora das threads de rede/cripto.
 */
internal class SupernodeLink(private val hub: () -> PeerHub?) {
  /** Um supernó: .onion, raiz (a chave do registro dele na rede) e nome exibido. */
  data class Node(val onion: String, val root: String, val name: String)

  private class Pending(val root: String, val f: CompletableFuture<JSONObject>)

  private val pending = ConcurrentHashMap<String, Pending>()
  private val counter = AtomicLong()
  /** Raízes de supernós com que este aparelho já falou (não são contatos: não entram na conversa nem na fila). */
  private val roots: MutableSet<String> = ConcurrentHashMap.newKeySet()

  fun isSupernode(root: String?): Boolean = root != null && root in roots

  /** Retorna `result` (pode ser null, ex.: keys.get sem pacotes). Lança em erro/timeout. */
  fun call(node: Node, op: String, args: JSONObject = JSONObject(), timeoutMs: Long = 120_000): JSONObject? {
    val h = hub() ?: throw IllegalStateException("nó não está pronto")
    roots += node.root
    val rid = "n-${counter.incrementAndGet()}"
    val f = CompletableFuture<JSONObject>()
    pending[rid] = Pending(node.root, f)
    try {
      h.sendFrame(node.root, node.onion, JSONObject().put("t", "rpc").put("rid", rid).put("op", op).put("args", args).toString())
      val r = try {
        f.get(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (e: java.util.concurrent.TimeoutException) {
        throw IllegalStateException("${node.name} não respondeu a tempo")
      } catch (e: java.util.concurrent.ExecutionException) {
        throw IllegalStateException(e.cause?.message ?: "${node.name} indisponível")
      }
      if (!r.optBoolean("ok")) throw IllegalStateException(r.optString("error", "erro no supernó"))
      return r.optJSONObject("result")
    } finally {
      pending.remove(rid)
    }
  }

  /** true se o frame veio de um supernó como resposta a este cliente (não repassar ao JS). */
  fun onFrame(root: String, frame: JSONObject): Boolean {
    if (!isSupernode(root) || frame.optString("t") != "rpc-r") return false
    val rid = frame.optString("rid")
    if (!rid.startsWith("n-")) return false
    val p = pending[rid] ?: return true
    // Só quem recebeu a pergunta pode responder (outro supernó não completa a chamada alheia).
    if (p.root == root && pending.remove(rid, p)) p.f.complete(frame)
    return true
  }

  /** O supernó caiu: as chamadas abertas para ele falham já (em vez de esperar o prazo). */
  fun fail(root: String, reason: String) {
    for ((rid, p) in pending) {
      if (p.root == root && pending.remove(rid, p)) p.f.completeExceptionally(IllegalStateException(reason))
    }
  }

  fun failAll(reason: String) {
    pending.values.forEach { it.f.completeExceptionally(IllegalStateException(reason)) }
    pending.clear()
  }
}

/**
 * Onde fica a mailbox de cada pessoa (ADR 0023): nos K supernós mais próximos de H("mbox:" + raiz) na rede.
 * Quem deposita e quem busca chegam aos mesmos K pela busca Kademlia — nenhum supernó é especial.
 *
 *  - Cache de 10 min por raiz: evita uma busca pelo Tor a cada mensagem.
 *  - Para a PRÓPRIA caixa, guarda os supernós que foram responsáveis nos últimos 15 dias (mais que os 14 dias de
 *    validade de um envelope). Se a vizinhança mudar (entrou um supernó mais próximo), o que ficou guardado nos
 *    antigos continua sendo buscado até vencer.
 */
internal class MailboxNodes(
  private val lookup: (ByteArray) -> List<SupernodeLink.Node>,
  private val kv: app.onyx.tor.e2ee.KvStore,
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val cache = ConcurrentHashMap<String, Pair<Long, List<SupernodeLink.Node>>>()

  /** Os K supernós responsáveis pela caixa de `root`. Lança se nenhum supernó respondeu. */
  fun of(root: String): List<SupernodeLink.Node> {
    val t = now()
    cache[root]?.let { (at, list) -> if (t - at < CACHE_MS) return list }
    val list = lookup(key(root))
    if (list.isEmpty()) throw IllegalStateException("nenhum supernó da rede respondeu")
    cache[root] = t to list
    return list
  }

  /** Esquece o cache de `root` (ex.: nenhum depósito deu certo — na próxima, busca de novo). */
  fun forget(root: String) {
    cache.remove(root)
  }

  /** Minha caixa: os K atuais (que entram no histórico) + os que foram responsáveis há pouco. */
  fun mine(myRoot: String): List<SupernodeLink.Node> {
    val current = try {
      of(myRoot)
    } catch (_: Exception) {
      emptyList()
    }
    val t = now()
    val prefix = "$USED$myRoot."
    for (n in current) kv.put(prefix + n.root, JSONObject().put("onion", n.onion).put("name", n.name).put("at", t).toString())
    val past = kv.keys(prefix).mapNotNull { k ->
      val j = kv.get(k)?.let { runCatching { JSONObject(it) }.getOrNull() }
      if (j == null || t - j.optLong("at") > KEEP_MS) {
        kv.remove(k)
        null
      } else {
        SupernodeLink.Node(j.getString("onion"), k.removePrefix(prefix), j.optString("name"))
      }
    }
    val all = (current + past).distinctBy { it.root }
    if (all.isEmpty()) throw IllegalStateException("nenhum supernó da rede respondeu")
    return all
  }

  fun wipe() {
    cache.clear()
    kv.keys(USED).forEach(kv::remove)
  }

  companion object {
    const val CACHE_MS = 10 * 60_000L
    const val KEEP_MS = 15 * 24 * 3600_000L
    private const val USED = "mbx.node."
    fun key(root: String): ByteArray = app.onyx.tor.net.NetRecords.dhtKey("mbox:$root")
  }
}

/**
 * Mailbox (ADR 0016, 0018 e 0023): supernós da rede + caixas em amigos.
 *  - deposita mensagens que não chegaram direto: cifra UMA vez e replica nos K supernós responsáveis pela caixa do
 *    destinatário e nas caixas dele em amigos (selado para ele); basta um depósito dar certo;
 *  - busca a própria caixa nos supernós responsáveis (60 s) e nas caixas em amigos (3 min), decifra, avisa a UI e
 *    confirma em cada lugar (o mesmo envelope pode vir de vários: duplicatas são descartadas);
 *  - devolve recibos de entrega ("rcpt") pelas mailboxes do remetente;
 *  - publica pacotes de chaves em cada supernó responsável (lotes diferentes: uma prekey de uso único nunca é
 *    entregue por dois supernós) para quem quiser iniciar conversa com este aparelho offline.
 */
internal class MailboxService(
  private val link: SupernodeLink,
  private val nodes: MailboxNodes,
  /** Há rede de supernós (sementes configuradas)? */
  private val netAvailable: () -> Boolean,
  private val e2ee: () -> E2ee,
  private val me: LocalIdentity,
  private val hub: () -> PeerHub?,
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
  private val pool = Executors.newFixedThreadPool(6) { r -> Thread(r, "onyx-mailbox-io") }
  private val tasks = mutableListOf<ScheduledFuture<*>>()
  private val seen = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

  fun start() {
    tasks += exec.scheduleWithFixedDelay({ safely("busca da caixa") { fetchAll() } }, 3, FETCH_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({ safely("busca nas caixas de amigos") { fetchContactBoxes() } }, 20, CONTACT_FETCH_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({ publishKeysOrRetry() }, 10, KEYS_EVERY_S, TimeUnit.SECONDS)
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

  @Volatile private var lastFetchAt = 0L

  fun fetchSoon() = exec.execute {
    safely("busca da caixa") { fetchAll() }
    safely("busca nas caixas de amigos") { fetchContactBoxes() }
  }

  /** Uma sessão com um supernó abriu: busca a caixa, a menos que tenha buscado há pouco (evita buscas em cascata). */
  fun fetchIfStale() {
    if (System.currentTimeMillis() - lastFetchAt > STALE_MS) exec.execute { safely("busca da caixa") { fetchAll() } }
  }

  /** Há onde depositar para `root`? (rede de supernós ou caixas dele em amigos) */
  fun canDeposit(root: String) = netAvailable() || contacts.boxesOf(root).isNotEmpty()

  /** Mensagens (id, texto plano já serializado) que não chegaram direto ao destinatário. */
  fun deposit(root: String, msgs: List<Pair<String, ByteArray>>, reason: String) = exec.execute {
    val failed = mutableListOf<String>()
    var lastError = ""
    for ((id, plain) in msgs) {
      try {
        ensureSession(root)
        val env = MailboxEnvelope.seal(e2ee(), root, id, plain, { me.card().encode() }, me::signWithDevice)
        val d = putEverywhere(root, id, env)
        if (d.nodes.isNotEmpty() || d.friends > 0) {
          val detail = storedDetail(d.nodes.size, d.friends)
          events.log("mensagem ${id.take(8)} guardada ($detail${if (d.nodes.isNotEmpty()) ": ${d.nodes.joinToString()}" else ""}) para ${root.take(8)}…")
          onStored(root, listOf(id), detail)
        } else {
          lastError = d.error
          failed += id
        }
      } catch (e: Exception) {
        lastError = e.message ?: e.javaClass.simpleName
        failed += id
      }
    }
    if (failed.isNotEmpty()) onDepositFailed(root, failed, "$reason; mailbox: $lastError")
  }

  /** Resultado de um depósito: em quais supernós deu certo, em quantas caixas de amigos, e o último erro. */
  private class Deposit(val nodes: List<String>, val friends: Int, val error: String)

  /**
   * Deposita o MESMO envelope nos K supernós responsáveis pela caixa do destinatário e em todas as caixas dele em
   * amigos, em paralelo.
   */
  private fun putEverywhere(root: String, id: String, env: String): Deposit {
    var lastError = "nenhuma mailbox disponível"
    val targets = if (netAvailable()) {
      try {
        nodes.of(root)
      } catch (e: Exception) {
        lastError = e.message ?: "rede indisponível"
        emptyList()
      }
    } else emptyList()
    val sn = targets.map { n ->
      n to pool.submit<Boolean> {
        link.call(n, "mbox.put", JSONObject().put("to", root).put("id", id).put("env", env))
        true
      }
    }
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
    val okNodes = sn.filter { (_, f) -> ok(f) }.map { it.first.name }
    val n = boxes.count { ok(it) }
    // Nenhum supernó aceitou: a vizinhança pode ter mudado — na próxima tentativa, busca os K de novo.
    if (targets.isNotEmpty() && okNodes.isEmpty()) nodes.forget(root)
    return Deposit(okNodes, n, lastError)
  }

  /** Sem sessão cifrada com `root`: pega um pacote de chaves dele em um dos supernós responsáveis pela caixa dele. */
  private fun ensureSession(root: String) {
    val e = e2ee()
    if (e.hasSession(root)) return
    if (!netAvailable()) throw IllegalStateException("sem sessão cifrada e sem rede de supernós para buscar as chaves")
    var last = "o destinatário ainda não publicou chaves na rede"
    for (n in nodes.of(root)) {
      try {
        val r = link.call(n, "keys.get", JSONObject().put("root", root)) ?: continue
        e.processBundle(root, MailboxEnvelope.verifyKeyRecord(root, r.getString("bundle")))
        events.onE2ee(root, "ready", "sessão criada pela rede (${n.name})")
        return
      } catch (ex: Exception) {
        last = "${n.name}: ${ex.message ?: ex.javaClass.simpleName}"
      }
    }
    throw IllegalStateException(last)
  }

  /** Busca a minha caixa em todos os supernós responsáveis (atuais e recentes), em paralelo. */
  private fun fetchAll() {
    if (!netAvailable() || hub() == null) return
    val owner = myRoot().takeIf { it.isNotEmpty() } ?: return
    lastFetchAt = System.currentTimeMillis()
    val list = nodes.mine(owner)
    val receipts = LinkedHashMap<String, MutableList<String>>()
    val jobs = list.map { n -> n to pool.submit<Int> { fetchFrom(n, receipts) } }
    val errors = mutableListOf<String>()
    for ((n, f) in jobs) {
      try {
        f.get(FETCH_TIMEOUT_S, TimeUnit.SECONDS)
      } catch (e: Exception) {
        f.cancel(true)
        val cause = if (e is java.util.concurrent.ExecutionException) e.cause ?: e else e
        errors += "${n.name}: ${cause.message ?: cause.javaClass.simpleName}"
      }
    }
    receipts.forEach { (to, ids) -> sendReceipt(to, ids) }
    if (errors.size == list.size) throw IllegalStateException(errors.joinToString("; "))
  }

  /** Busca e confirma o que um supernó guarda para mim. Retorna quantos envelopes vieram. */
  private fun fetchFrom(n: SupernodeLink.Node, receipts: MutableMap<String, MutableList<String>>): Int {
    var got = 0
    repeat(MAX_FETCH_ROUNDS) {
      val r = link.call(n, "mbox.fetch", JSONObject().put("limit", 50)) ?: return got
      val list = r.optJSONArray("envelopes") ?: return got
      if (list.length() == 0) return got
      val done = JSONArray()
      for (i in 0 until list.length()) {
        val item = list.getJSONObject(i)
        val from = item.getString("from")
        // Uma decifração por vez (o ratchet muda a cada mensagem); a mesma mensagem vinda de outro supernó
        // é reconhecida como duplicata e só é confirmada.
        openSafely(from) { synchronized(receipts) { handle(from, item.getString("env"), receipts) } }
        done.put(item.getString("id")) // sucesso ou falha permanente: some da caixa
      }
      link.call(n, "mbox.ack", JSONObject().put("ids", done))
      got += list.length()
      if (list.length() < 50) return got
    }
    return got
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
    val peer = PeerId(from, c?.onion ?: "", c?.name ?: "", c?.device ?: "", null)
    events.onInboundMessage(peer, opened.id, body.optString("text").take(Wire.MAX_TEXT_CHARS), body.optLong("ts"))
  }

  private fun sendReceipt(to: String, ids: List<String>) {
    try {
      if (!canDeposit(to)) return
      val plain = JSONObject().put("k", "rcpt").put("ids", JSONArray(ids)).put("ts", System.currentTimeMillis())
        .toString().toByteArray(Charsets.UTF_8)
      val id = "r-" + UUID.randomUUID().toString()
      val env = MailboxEnvelope.seal(e2ee(), to, id, plain, { me.card().encode() }, me::signWithDevice)
      val d = putEverywhere(to, id, env)
      if (d.nodes.isEmpty() && d.friends == 0) events.log("recibo de entrega não enviado: ${d.error}")
    } catch (e: Exception) {
      events.log("recibo de entrega não enviado: ${e.message}")
    }
  }

  /** Sem achar os supernós da caixa (ex.: rede ainda subindo), tenta de novo em 2 min em vez de esperar 30. */
  private fun publishKeysOrRetry() {
    try {
      publishKeys()
    } catch (e: Exception) {
      events.log("mailbox — publicação de chaves: ${e.message ?: e.javaClass.simpleName}; nova tentativa em 2 min")
      if (!exec.isShutdown) exec.schedule({ publishKeysOrRetry() }, KEYS_RETRY_S, TimeUnit.SECONDS)
    }
  }

  /**
   * Pacotes de chaves em cada supernó responsável pela minha caixa. Cada supernó recebe um lote PRÓPRIO de prekeys
   * de uso único, então nenhuma é entregue duas vezes por supernós diferentes.
   */
  private fun publishKeys() {
    if (!netAvailable() || hub() == null) return
    val owner = myRoot().takeIf { it.isNotEmpty() } ?: return
    for (n in nodes.of(owner)) {
      try {
        val count = link.call(n, "keys.count")?.optInt("count") ?: continue
        if (count >= MIN_PUBLISHED) continue
        val e = e2ee()
        val card = me.card().encode()
        val bundles = JSONArray()
        e.publishBundles(PUBLISH_BATCH).forEach { (kid, b) ->
          bundles.put(JSONObject().put("kid", kid).put("bundle", MailboxEnvelope.keyRecord(b, card, me::signWithDevice)))
        }
        val fallback = MailboxEnvelope.keyRecord(e.fallbackBundle(), card, me::signWithDevice)
        link.call(n, "keys.put", JSONObject().put("bundles", bundles).put("fallback", fallback))
        events.log("$PUBLISH_BATCH pacote(s) de chaves publicados em ${n.name}")
      } catch (e: Exception) {
        events.log("chaves em ${n.name}: ${e.message ?: e.javaClass.simpleName}")
      }
    }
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
    const val KEYS_RETRY_S = 120L
    const val MIN_PUBLISHED = 20
    const val PUBLISH_BATCH = 25
    const val MAX_FETCH_ROUNDS = 5
    const val PUT_TIMEOUT_S = 150L
    const val FETCH_TIMEOUT_S = 240L
    /** Sessão com supernó abriu: só busca de novo se a última busca foi há mais que isso. */
    const val STALE_MS = 30_000L

    /** Texto do estado "guardada" na conversa (ex.: "em 3 supernós + 2 amigos"). */
    fun storedDetail(supernodes: Int, friends: Int): String {
      val s = if (supernodes > 0) "$supernodes supernó${if (supernodes > 1) "s" else ""}" else null
      val f = if (friends > 0) "$friends amigo${if (friends > 1) "s" else ""}" else null
      return "em " + listOfNotNull(s, f).joinToString(" + ")
    }
  }
}
