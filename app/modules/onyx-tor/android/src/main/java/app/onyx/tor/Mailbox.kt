package app.onyx.tor

import app.onyx.tor.e2ee.E2ee
import app.onyx.tor.identity.IdentityCard
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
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
 * Mailbox (ADR 0016, etapa 4a: supernó como mailbox).
 *  - deposita no supernó mensagens que não puderam ser entregues diretamente;
 *  - busca a própria caixa periodicamente, decifra, avisa a UI e confirma (ack);
 *  - devolve recibos de entrega ("rcpt") pela mailbox do remetente;
 *  - publica pacotes de chaves para quem quiser iniciar conversa com este aparelho offline.
 */
internal class MailboxService(
  private val link: SupernodeLink,
  private val e2ee: () -> E2ee,
  private val me: LocalIdentity,
  private val hub: () -> PeerHub?,
  private val registryKey: () -> String?,
  private val events: PeerEvents,
  private val onStored: (root: String, ids: List<String>) -> Unit,
  /** Depósito falhou (ex.: supernó offline): a mensagem continua na fila de saída. */
  private val onDepositFailed: (root: String, ids: List<String>, reason: String) -> Unit,
) {
  private val exec = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "onyx-mailbox") }
  private val tasks = mutableListOf<ScheduledFuture<*>>()
  private val seen = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

  fun start() {
    tasks += exec.scheduleWithFixedDelay({ safely("busca da caixa") { fetchAll() } }, 3, FETCH_EVERY_S, TimeUnit.SECONDS)
    tasks += exec.scheduleWithFixedDelay({ safely("publicação de chaves") { publishKeys() } }, 10, KEYS_EVERY_S, TimeUnit.SECONDS)
  }

  fun stop() {
    tasks.forEach { it.cancel(false) }
    tasks.clear()
    exec.shutdownNow()
  }

  fun fetchSoon() = exec.execute { safely("busca da caixa") { fetchAll() } }

  /** Mensagens (id, texto plano já serializado) que não chegaram direto ao destinatário. */
  fun deposit(root: String, msgs: List<Pair<String, ByteArray>>, reason: String) = exec.execute {
    val stored = mutableListOf<String>()
    val failed = mutableListOf<String>()
    var lastError = ""
    for ((id, plain) in msgs) {
      try {
        ensureSession(root)
        val env = MailboxEnvelope.seal(e2ee(), root, id, plain, { me.card().encode() }, me::signWithDevice)
        link.call("mbox.put", JSONObject().put("to", root).put("id", id).put("env", env))
        stored += id
      } catch (e: Exception) {
        lastError = e.message ?: e.javaClass.simpleName
        failed += id
      }
    }
    if (failed.isNotEmpty()) onDepositFailed(root, failed, "$reason; mailbox: $lastError")
    if (stored.isNotEmpty()) {
      events.log("${stored.size} mensagem(ns) guardada(s) no supernó para ${root.take(8)}…")
      onStored(root, stored)
    }
  }

  private fun ensureSession(root: String) {
    val e = e2ee()
    if (e.hasSession(root)) return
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
        val boxId = item.getString("id")
        val from = item.getString("from")
        try {
          handle(from, item.getString("env"), receipts)
        } catch (e: org.signal.libsignal.protocol.DuplicateMessageException) {
          // já processada antes (ex.: ack não chegou ao supernó) — só confirmar de novo
        } catch (e: Exception) {
          events.log("envelope de ${from.take(8)}… descartado: ${e.javaClass.simpleName} ${e.message ?: ""}")
        }
        done.put(boxId) // sucesso ou falha permanente: some da caixa
      }
      link.call("mbox.ack", JSONObject().put("ids", done))
      receipts.forEach { (to, ids) -> sendReceipt(to, ids) }
      if (list.length() < 50) return
    }
  }

  private fun handle(from: String, envText: String, receipts: MutableMap<String, MutableList<String>>) {
    val opened = MailboxEnvelope.open(e2ee(), from, envText)
    val body = JSONObject(String(opened.plaintext, Charsets.UTF_8))
    if (body.optString("k") == "rcpt") {
      val ids = body.optJSONArray("ids") ?: JSONArray()
      for (i in 0 until ids.length()) events.onDelivered(from, ids.getString(i), -1)
      return
    }
    receipts.getOrPut(from) { mutableListOf() } += opened.id
    if (!remember(opened.id)) return
    events.onE2ee(from, "ready", null)
    val c = opened.card
    val peer = PeerId(from, c?.onion ?: "", c?.name ?: "", c?.device ?: "", c?.let { IdentityCard.verifiedUsername(it, registryKey()) })
    events.onInboundMessage(peer, opened.id, body.optString("text").take(Wire.MAX_TEXT_CHARS), body.optLong("ts"))
  }

  private fun sendReceipt(to: String, ids: List<String>) {
    try {
      val plain = JSONObject().put("k", "rcpt").put("ids", JSONArray(ids)).put("ts", System.currentTimeMillis())
        .toString().toByteArray(Charsets.UTF_8)
      val id = "r-" + UUID.randomUUID().toString()
      val env = MailboxEnvelope.seal(e2ee(), to, id, plain, { me.card().encode() }, me::signWithDevice)
      link.call("mbox.put", JSONObject().put("to", to).put("id", id).put("env", env))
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
    const val KEYS_EVERY_S = 30 * 60L
    const val MIN_PUBLISHED = 20
    const val PUBLISH_BATCH = 25
    const val MAX_FETCH_ROUNDS = 5
  }
}
