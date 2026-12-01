package app.onyx.tor

import app.onyx.tor.e2ee.KvStore
import app.onyx.tor.identity.Crypto
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Selo dos depósitos em mailbox de amigo (ADR 0018): AES-256-GCM com uma chave POR AMIGO,
 * derivada do segredo do dono. O anfitrião (também amigo) não abre o depósito dos outros, e o
 * dono descobre o remetente pela chave que abriu.
 */
internal object BlobSeal {
  fun friendKey(master: ByteArray, friendRoot: String): ByteArray {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(master, "HmacSHA256"))
    return mac.doFinal("onyx-mbx-seal-v1|$friendRoot".toByteArray(Charsets.UTF_8))
  }

  fun seal(key: ByteArray, ownerRoot: String, plaintext: String): String {
    val nonce = Crypto.randomBytes(12)
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
    c.updateAAD(aad(ownerRoot))
    return Crypto.b64(nonce + c.doFinal(plaintext.toByteArray(Charsets.UTF_8)))
  }

  /** null se esta chave não abre o blob. */
  fun open(key: ByteArray, ownerRoot: String, blob: String): String? = try {
    val raw = Crypto.unb64(blob)
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, raw.copyOfRange(0, 12)))
    c.updateAAD(aad(ownerRoot))
    String(c.doFinal(raw.copyOfRange(12, raw.size)), Charsets.UTF_8)
  } catch (e: Exception) {
    null
  }

  private fun aad(ownerRoot: String) = "onyx-mbx-blob-v1|$ownerRoot".toByteArray(Charsets.UTF_8)
}

/** Cliente anônimo (sem cartão) para o `.onion` de mailbox de um amigo, via SOCKS do Tor. */
internal class MailboxClient(socksPort: Int) {
  private val http = OkHttpClient.Builder()
    .proxy(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", socksPort)))
    .connectTimeout(45, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .build()

  /** Abre uma conexão, roda `block` com uma função de requisição (bloqueante) e fecha. */
  fun <T> session(onion: String, timeoutMs: Long = 60_000, block: (call: (JSONObject) -> JSONObject) -> T): T {
    val incoming = LinkedBlockingQueue<Any>()
    val opened = CompletableFuture<Unit>()
    val ws = http.newWebSocket(Request.Builder().url("ws://$onion.onion/").build(), object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) { opened.complete(Unit) }
      override fun onMessage(webSocket: WebSocket, text: String) { Wire.parse(text)?.let { incoming.put(it) } }
      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        incoming.put(IllegalStateException("conexão fechada ($reason)"))
      }
      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        opened.completeExceptionally(t)
        incoming.put(t)
      }
    })
    try {
      try {
        opened.get(timeoutMs + 45_000, TimeUnit.MILLISECONDS)
      } catch (e: java.util.concurrent.ExecutionException) {
        throw IllegalStateException("mailbox inalcançável: ${e.cause?.message ?: "erro"}")
      } catch (e: java.util.concurrent.TimeoutException) {
        throw IllegalStateException("mailbox inalcançável: tempo esgotado")
      }
      var n = 0
      fun call(req: JSONObject): JSONObject {
        val rid = (++n).toString()
        ws.send(req.put("rid", rid).toString())
        while (true) {
          val x = incoming.poll(timeoutMs, TimeUnit.MILLISECONDS) ?: throw IllegalStateException("mailbox não respondeu")
          if (x is Throwable) throw IllegalStateException(x.message ?: "mailbox indisponível")
          val r = x as JSONObject
          if (r.optString("rid") != rid) continue
          if (!r.optBoolean("ok")) throw MailboxRefused(r.optString("error", "recusado"))
          return r
        }
      }
      return block(::call)
    } finally {
      ws.close(1000, "fim")
    }
  }

  fun shutdown() {
    http.dispatcher.executorService.shutdown()
  }
}

/**
 * Estado e protocolo de controle da mailbox de amigos (ADR 0018), nos três papéis:
 *  - DONO: pede caixas a amigos, publica a lista (com chave de selo por amigo) e guarda as credenciais;
 *  - ANFITRIÃO: concede caixas a contatos aceitos (MailboxHost);
 *  - REMETENTE: guarda a lista mais recente de cada contato.
 * Persistido no KvStore cifrado ("onyx_mbx").
 */
internal class ContactMailboxes(
  private val kv: KvStore,
  val host: MailboxHost,
  /** Envia uma mensagem de controle (E2EE, fila durável). Retorna o id (ou null se sem endereço). */
  private val sendControl: (root: String, onion: String, body: JSONObject) -> String?,
  /** Tira da fila de saída uma mensagem de controle superada (ex.: lista antiga). */
  private val cancelControl: (id: String) -> Unit,
  /** `.onion` da minha mailbox (null enquanto não publicado). */
  private val hostOnion: () -> String?,
  private val onHostingChanged: (Boolean) -> Unit,
  private val log: (String) -> Unit,
  private val now: () -> Long = System::currentTimeMillis,
) {
  data class Policy(val hosting: Boolean, val useContacts: Boolean, val target: Int)
  /** Caixa que um amigo (host) me concedeu. */
  data class MyBox(val host: String, val onion: String, val box: String, val fetch: String, val dep: String, val at: Long)
  /** Caixa de um contato (dono) onde eu posso depositar. */
  data class PeerBox(val onion: String, val box: String, val dep: String, val seal: ByteArray)

  private val lastSeen = ConcurrentHashMap<String, Long>()
  private val fetchState = ConcurrentHashMap<String, String>() // host -> "ok" | erro

  // ---------------------------------------------------------------- política

  /**
   * Padrão: participa (guarda e usa). Reciprocidade: só usa amigos como mailbox quem também guarda
   * para eles — `useContacts` é sempre falso com `hosting` desligado.
   */
  @Synchronized
  fun policy(): Policy = kv.get(POLICY)?.let {
    val j = JSONObject(it)
    val hosting = j.optBoolean("hosting", true)
    Policy(hosting, hosting && j.optBoolean("useContacts", true), j.optInt("target", DEFAULT_TARGET).coerceIn(1, MAX_TARGET))
  } ?: Policy(true, true, DEFAULT_TARGET)

  /** Contatos aceitos (raiz -> .onion), vindos do app. */
  @Synchronized
  fun friends(): Map<String, String> = kv.get(FRIENDS)?.let { s ->
    val j = JSONObject(s)
    j.keys().asSequence().associateWith { j.getString(it) }
  } ?: emptyMap()

  @Synchronized
  fun setPolicy(p: Policy) {
    val old = policy()
    val np = p.copy(useContacts = p.useContacts && p.hosting, target = p.target.coerceIn(1, MAX_TARGET))
    kv.put(POLICY, JSONObject().put("hosting", np.hosting).put("useContacts", np.useContacts).put("target", np.target).toString())
    if (old.hosting && !np.hosting) {
      // Deixou de ser mailbox: avisa os donos e apaga tudo.
      for (b in host.boxes()) {
        host.revoke(b.id)
        friends()[b.owner]?.let { sendControl(b.owner, it, ctl("mbx-drop").put("box", b.id)) }
      }
    }
    if (old.hosting != np.hosting) onHostingChanged(np.hosting)
    if (!np.useContacts) myBoxes().forEach { dropMyBox(it, notify = true) }
    // Religou "usar amigos": pede de novo já, sem esperar o intervalo de pedidos/recusas anteriores.
    if (!old.useContacts && np.useContacts) listOf(REQ, DENY).forEach { p -> kv.keys(p).forEach(kv::remove) }
    tick()
  }

  @Synchronized
  fun setFriends(friends: Map<String, String>) {
    val j = JSONObject()
    friends.forEach { (r, o) -> j.put(r, o) }
    kv.put(FRIENDS, j.toString())
    // Anfitrião: só contatos aceitos têm caixa.
    host.revokeAllExcept(friends.keys).forEach { log("caixa de ${it.owner.take(8)}… removida (não é mais contato)") }
    // Dono: caixas em quem não é mais contato saem da lista.
    myBoxes().filter { it.host !in friends }.forEach { dropMyBox(it, notify = false) }
    // Listas de quem não é mais contato deixam de ser usadas.
    kv.keys(PEER).map { it.removePrefix(PEER) }.filter { it !in friends }.forEach { kv.remove(PEER + it) }
    tick()
  }

  // ------------------------------------------------------------------ dono

  @Synchronized
  fun myBoxes(): List<MyBox> = kv.keys(MINE).mapNotNull { k ->
    kv.get(k)?.let {
      try {
        val j = JSONObject(it)
        MyBox(j.getString("host"), j.getString("onion"), j.getString("box"), j.getString("fetch"), j.getString("dep"), j.getLong("at"))
      } catch (e: Exception) {
        null
      }
    }
  }

  /** Chaves de selo de cada amigo (para abrir os depósitos). */
  @Synchronized
  fun sealKeys(): List<Pair<String, ByteArray>> {
    val m = master()
    return friends().keys.map { it to BlobSeal.friendKey(m, it) }
  }

  /** Pede caixas que faltam e envia a lista atual a quem ainda não a tem. */
  @Synchronized
  fun tick() {
    val p = policy()
    val fr = friends()
    val mine = myBoxes()
    if (p.useContacts) {
      mine.drop(p.target).forEach { dropMyBox(it, notify = true) } // alvo diminuiu
      val pending = kv.keys(REQ).count { now() - (kv.get(it)?.toLongOrNull() ?: 0) < REQ_RETRY_MS }
      val need = p.target - mine.size.coerceAtMost(p.target) - pending
      if (need > 0) {
        val have = mine.map { it.host }.toSet()
        fr.keys
          .filter { it !in have && !recently(REQ + it, REQ_RETRY_MS) && !recently(DENY + it, DENY_RETRY_MS) }
          .sortedByDescending { lastSeen[it] ?: 0 }
          .take(need)
          .forEach { r ->
            kv.put(REQ + r, now().toString())
            sendControl(r, fr.getValue(r), ctl("mbx-req").put("hosting", p.hosting))
            log("pedido de mailbox enviado a ${r.take(8)}…")
          }
      }
    }
    publishList()
  }

  fun onPeerOpen(root: String) {
    lastSeen[root] = now()
    if (root in friends()) tick()
  }

  /** Resultado da busca numa caixa minha. Caixa sumiu/credencial recusada → sai da lista. */
  @Synchronized
  fun reportFetch(b: MyBox, error: String?, refused: Boolean) {
    fetchState[b.host] = error ?: "ok"
    if (refused && (error == MailboxHost.UNKNOWN_BOX || error == MailboxHost.BAD_TOKEN)) {
      log("mailbox em ${b.host.take(8)}… não existe mais — pedindo outra")
      dropMyBox(b, notify = false)
      tick()
    }
  }

  private fun dropMyBox(b: MyBox, notify: Boolean) {
    kv.remove(MINE + b.host)
    if (notify) friends()[b.host]?.let { sendControl(b.host, it, ctl("mbx-drop").put("box", b.box)) }
    bumpList()
  }

  private fun bumpList() {
    kv.put(VER, (listVersion() + 1).toString())
  }

  private fun listVersion() = kv.get(VER)?.toIntOrNull() ?: 0

  private fun publishList() {
    val ver = listVersion()
    if (ver == 0) return
    val fr = friends()
    val m = master()
    for ((r, onion) in fr) {
      if ((kv.get(SENT + r)?.toIntOrNull() ?: 0) == ver) continue
      // Para o amigo r: só as caixas que NÃO são dele (ele não precisa depositar em si mesmo).
      val forHim = JSONArray()
      myBoxes().forEach { if (it.host != r) forHim.put(JSONObject().put("onion", it.onion).put("box", it.box).put("dep", it.dep)) }
      kv.get(SENTID + r)?.let(cancelControl) // lista antiga ainda na fila: não precisa mais sair
      val id = sendControl(r, onion, ctl("mbx-list").put("ver", ver).put("seal", Crypto.b64(BlobSeal.friendKey(m, r))).put("boxes", forHim))
      if (id != null) {
        kv.put(SENT + r, ver.toString())
        kv.put(SENTID + r, id)
      }
    }
  }

  // ---------------------------------------------------- mensagens de controle

  /** Mensagem de controle recebida (já decifrada e autenticada como vinda de `from`). */
  @Synchronized
  fun handleControl(from: String, body: JSONObject) {
    val fr = friends()
    when (body.optString("k")) {
      "mbx-req" -> {
        val onion = fr[from] ?: return log("pedido de mailbox de quem não é contato — ignorado")
        val reason = when {
          !policy().hosting -> "não é mailbox"
          !body.optBoolean("hosting") -> "reciprocidade: quem usa amigos como mailbox precisa guardar para eles"
          else -> ""
        }
        if (reason.isNotEmpty()) { sendControl(from, onion, ctl("mbx-deny").put("reason", reason)); return }
        if (hostOnion() == null) {
          // Endereço de mailbox ainda publicando (ex.: Tor do aparelho ainda subindo): responde quando ficar pronto.
          kv.put(HREQ + from, now().toString())
          log("pedido de mailbox de ${from.take(8)}… aguardando o endereço de mailbox ficar pronto")
          return
        }
        grantTo(from, onion)
      }
      "mbx-grant" -> {
        kv.remove(REQ + from)
        val box = body.optString("box")
        val onion = Wire.normalizeOnion(body.optString("onion"))
        val p = policy()
        val mine = myBoxes()
        val already = mine.any { it.host == from }
        if (from !in fr || !p.useContacts || onion == null || (!already && mine.size >= p.target)) {
          fr[from]?.let { sendControl(from, it, ctl("mbx-drop").put("box", box)) }
          return
        }
        kv.put(
          MINE + from,
          JSONObject().put("host", from).put("onion", onion).put("box", box)
            .put("fetch", body.getString("fetch")).put("dep", body.getString("dep")).put("at", now()).toString(),
        )
        log("mailbox concedida por ${from.take(8)}…")
        bumpList()
        publishList()
      }
      "mbx-deny" -> {
        kv.remove(REQ + from)
        kv.put(DENY + from, now().toString())
        log("${from.take(8)}… recusou ser mailbox: ${body.optString("reason")}")
      }
      "mbx-drop" -> {
        val box = body.optString("box")
        host.boxOf(from)?.takeIf { it.id == box }?.let { host.revoke(it.id) }
        myBoxes().firstOrNull { it.host == from && it.box == box }?.let {
          dropMyBox(it, notify = false)
          tick()
        }
      }
      "mbx-list" -> {
        val ver = body.optInt("ver")
        val prev = kv.get(PEER + from)?.let { JSONObject(it).optInt("ver") } ?: 0
        if (from !in fr || ver <= prev) return
        val boxes = JSONArray()
        val arr = body.optJSONArray("boxes") ?: JSONArray()
        for (i in 0 until minOf(arr.length(), MAX_TARGET)) {
          val b = arr.optJSONObject(i) ?: continue
          val o = Wire.normalizeOnion(b.optString("onion")) ?: continue
          if (o == hostOnion()) continue // é a minha própria mailbox
          boxes.put(JSONObject().put("onion", o).put("box", b.optString("box")).put("dep", b.optString("dep")))
        }
        val seal = body.optString("seal")
        if (Crypto.unb64(seal).size != 32) return
        kv.put(PEER + from, JSONObject().put("ver", ver).put("seal", seal).put("boxes", boxes).toString())
        log("lista de mailboxes de ${from.take(8)}…: ${boxes.length()} caixa(s)")
      }
    }
  }

  // --------------------------------------------------------------- remetente

  /** Caixas onde posso depositar para `owner` (vazio se ele não me deu lista). */
  @Synchronized
  fun boxesOf(owner: String): List<PeerBox> {
    val j = kv.get(PEER + owner)?.let { JSONObject(it) } ?: return emptyList()
    val seal = Crypto.unb64(j.getString("seal"))
    val arr = j.optJSONArray("boxes") ?: return emptyList()
    return (0 until arr.length()).map { arr.getJSONObject(it) }.map { PeerBox(it.getString("onion"), it.getString("box"), it.getString("dep"), seal) }
  }

  // ------------------------------------------------------------------- status

  @Synchronized
  fun status(): Map<String, Any?> {
    val p = policy()
    return mapOf(
      "hosting" to p.hosting,
      "hostReady" to (hostOnion() != null),
      "useContacts" to p.useContacts,
      "target" to p.target,
      "hosted" to host.stats(),
      "hostedFor" to host.boxes().map { it.owner },
      "myBoxes" to myBoxes().map { mapOf("host" to it.host, "since" to it.at.toDouble(), "state" to (fetchState[it.host] ?: "aguardando")) },
      "pending" to kv.keys(REQ).map { it.removePrefix(REQ) },
    )
  }

  /** O endereço de mailbox acabou de ser publicado: responde aos pedidos que chegaram antes. */
  @Synchronized
  fun onHostReady() {
    val fr = friends()
    for (k in kv.keys(HREQ)) {
      val from = k.removePrefix(HREQ)
      kv.remove(k)
      val onion = fr[from] ?: continue
      if (policy().hosting && hostOnion() != null) grantTo(from, onion)
    }
    tick()
  }

  private fun grantTo(from: String, onion: String) {
    val g = host.grant(from)
    if (g == null) { sendControl(from, onion, ctl("mbx-deny").put("reason", "sem espaço")); return }
    sendControl(from, onion, ctl("mbx-grant").put("onion", hostOnion()).put("box", g.box).put("fetch", g.fetch).put("dep", g.dep))
    log("caixa de mailbox concedida a ${from.take(8)}…")
  }

  @Synchronized
  fun wipe() {
    host.wipe()
    listOf(POLICY, FRIENDS, VER, MASTER).forEach(kv::remove)
    listOf(MINE, REQ, DENY, SENT, SENTID, PEER, HREQ).forEach { p -> kv.keys(p).forEach(kv::remove) }
  }

  // ------------------------------------------------------------------- util

  private fun master(): ByteArray = kv.get(MASTER)?.let(Crypto::unb64)
    ?: Crypto.randomBytes(32).also { kv.put(MASTER, Crypto.b64(it)) }

  private fun recently(key: String, window: Long) = (kv.get(key)?.toLongOrNull())?.let { now() - it < window } ?: false

  private fun ctl(k: String) = JSONObject().put("k", k).put("ts", now())

  companion object {
    const val DEFAULT_TARGET = 3
    const val MAX_TARGET = 5
    const val REQ_RETRY_MS = 30 * 60_000L
    const val DENY_RETRY_MS = 24 * 60 * 60_000L
    private const val POLICY = "policy"
    private const val FRIENDS = "friends"
    private const val VER = "list.ver"
    private const val MASTER = "seal.master"
    private const val MINE = "mine."
    private const val REQ = "req."
    private const val DENY = "deny."
    private const val SENT = "sent."
    private const val SENTID = "sentid."
    private const val PEER = "peer."
    /** Pedidos recebidos enquanto o endereço de mailbox ainda não estava publicado. */
    private const val HREQ = "hreq."
  }
}
