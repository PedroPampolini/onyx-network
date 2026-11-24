package app.onyx.tor

import app.onyx.tor.identity.Crypto
import app.onyx.tor.identity.Handshake
import app.onyx.tor.identity.IdentityCard
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.java_websocket.WebSocket as ServerConn
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Protocolo da FASE 1 (frames JSON sobre WebSocket, via Onion Service).
 *
 * Handshake (ver identity/Handshake.kt):
 *   {"t":"hello","card":"onyx1:...","nonce":"<b64>"}
 *   {"t":"welcome","card":"onyx1:...","nonce":"<b64>","sig":"<b64>"}
 *   {"t":"auth","sig":"<b64>"}
 * Depois de autenticada, a sessão é BIDIRECIONAL — qualquer lado envia:
 *   {"t":"msg","id":"<uuid>","text":"...","ts":<ms>}
 *   {"t":"ack","id":"<uuid>"}
 *
 * Sem E2EE ainda: o conteúdo é protegido pelo transporte do Tor (Fase 2: libsignal).
 */
internal object Wire {
  const val MAX_FRAME_CHARS = 64 * 1024
  const val MAX_TEXT_CHARS = 4000
  private val ONION = Regex("^[a-z2-7]{56}$")

  fun normalizeOnion(input: String): String? {
    val host = input.trim().lowercase().removePrefix("ws://").removePrefix("http://")
      .substringBefore('/').removeSuffix(".onion")
    return if (ONION.matches(host)) host else null
  }

  fun parse(text: String): JSONObject? =
    if (text.length > MAX_FRAME_CHARS) null else try { JSONObject(text) } catch (e: Exception) { null }
}

/** Identidade de um peer já autenticado. */
internal data class PeerId(val root: String, val onion: String, val name: String)

internal interface PeerEvents {
  fun onInboundMessage(peer: PeerId, id: String, text: String, ts: Long)
  fun onDelivered(root: String, id: String, rttMs: Long)
  fun onPeerState(root: String?, onion: String?, name: String?, state: String, detail: String?)
  fun onSendFailed(root: String, ids: List<String>, reason: String)
  fun log(line: String)
}

/** O que a camada de rede precisa da identidade local. */
internal interface LocalIdentity {
  fun card(): IdentityCard
  fun signWithDevice(message: ByteArray): String
}

/**
 * Gerencia sessões autenticadas (entrada e saída), fila de envio e reconexão.
 * Sessões são indexadas pela chave RAIZ do peer.
 */
internal class PeerHub(
  socksPort: Int,
  private val me: LocalIdentity,
  private val events: PeerEvents,
) {
  private class Session(val peer: PeerId, val send: (String) -> Boolean, val close: () -> Unit)

  private val sessions = ConcurrentHashMap<String, Session>()
  private val pending = ConcurrentHashMap<String, MutableList<Pair<String, String>>>() // root -> (id, frame)
  private val dialing = ConcurrentHashMap<String, Boolean>()
  private val sentAt = ConcurrentHashMap<String, Long>()
  private val seenIds = Collections.synchronizedSet(LinkedHashSet<String>())
  private val scheduler = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "onyx-peers") }

  private val http = OkHttpClient.Builder()
    // Com proxy SOCKS o OkHttp não resolve DNS localmente: o .onion vai para o Tor.
    .proxy(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", socksPort)))
    // Conexão a .onion travada costuma funcionar ao tentar de novo (novo circuito):
    // timeout menor + novas tentativas é melhor que esperar 120 s.
    .connectTimeout(45, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(30, TimeUnit.SECONDS)
    .build()

  // ------------------------------------------------------------------ envio

  fun connect(root: String, onion: String) {
    if (sessions.containsKey(root)) return
    dial(root, onion, attempt = 1)
  }

  fun send(root: String, onion: String, text: String): String {
    val id = UUID.randomUUID().toString()
    val now = System.currentTimeMillis()
    val frame = JSONObject().put("t", "msg").put("id", id).put("text", text.take(Wire.MAX_TEXT_CHARS)).put("ts", now).toString()
    sentAt[id] = now
    val s = sessions[root]
    if (s == null || !s.send(frame)) {
      pending.getOrPut(root) { Collections.synchronizedList(mutableListOf()) }.add(id to frame)
      dial(root, onion, attempt = 1)
    }
    return id
  }

  fun closeAll() {
    sessions.values.forEach { it.close() }
    sessions.clear(); pending.clear(); dialing.clear()
    scheduler.shutdownNow()
    http.dispatcher.executorService.shutdown()
  }

  // ------------------------------------------------------------- saída (I)

  private fun dial(root: String, onion: String, attempt: Int) {
    if (sessions.containsKey(root) || dialing.putIfAbsent(root, true) != null) return
    events.onPeerState(root, onion, null, "connecting", if (attempt > 1) "tentativa $attempt de $MAX_ATTEMPTS" else null)
    val startedAt = System.currentTimeMillis()
    val nonceI = Crypto.b64(Crypto.randomBytes(Handshake.NONCE_BYTES))
    val myCard = me.card()
    var authed: Session? = null

    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        webSocket.send(JSONObject().put("t", "hello").put("card", myCard.encode()).put("nonce", nonceI).toString())
        scheduler.schedule({ if (authed == null) webSocket.close(4001, "handshake expirou") }, HANDSHAKE_TIMEOUT_S, TimeUnit.SECONDS)
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        val json = Wire.parse(text) ?: return
        val s = authed
        if (s != null) { handleFrame(s, json); return }
        if (json.optString("t") != "welcome") { webSocket.close(4002, "esperava welcome"); return }
        try {
          val card = IdentityCard.decodeVerified(json.getString("card"))
          require(card.root == root) { "o .onion respondeu com OUTRA identidade" }
          require(card.onion == onion) { "cartão não corresponde ao .onion discado" }
          val nonceR = json.getString("nonce")
          require(Handshake.verifyDeviceSig(card, Handshake.respTranscript(nonceI, nonceR, onion, myCard.onion), json.getString("sig"))) {
            "prova de identidade inválida"
          }
          val sig = me.signWithDevice(Handshake.initTranscript(nonceI, nonceR, onion, myCard.onion))
          webSocket.send(JSONObject().put("t", "auth").put("sig", sig).toString())
          val session = Session(PeerId(card.root, card.onion, card.name), { webSocket.send(it) }, { webSocket.close(1001, "encerrando") })
          authed = session
          dialing.remove(root)
          register(session, "saída, ${System.currentTimeMillis() - startedAt} ms")
        } catch (e: Exception) {
          events.log("handshake de saída rejeitado: ${e.message}")
          webSocket.close(4003, "handshake inválido")
        }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = ended(reason)

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
        ended(t.message ?: t.javaClass.simpleName)

      private fun ended(reason: String) {
        val s = authed
        if (s != null) { unregister(s, reason); return }
        dialing.remove(root)
        if (sessions.containsKey(root)) return // chegou uma sessão de entrada nesse meio-tempo
        if (attempt < MAX_ATTEMPTS) {
          val delay = RETRY_DELAYS_S[attempt - 1]
          events.onPeerState(root, onion, null, "retrying", "$reason — nova tentativa em ${delay}s")
          scheduler.schedule({ dial(root, onion, attempt + 1) }, delay, TimeUnit.SECONDS)
        } else {
          val ids = pending.remove(root)?.map { it.first }.orEmpty()
          events.onPeerState(root, onion, null, "failed", reason)
          if (ids.isNotEmpty()) events.onSendFailed(root, ids, reason)
        }
      }
    }
    http.newWebSocket(Request.Builder().url("ws://$onion.onion/").build(), listener)
  }

  // ----------------------------------------------------------- entrada (R)

  /** Chamado pelo servidor local para cada frame de uma conexão de entrada. */
  inner class Inbound(private val conn: ServerConn) {
    private var nonceI: String? = null
    private var nonceR: String? = null
    private var card: IdentityCard? = null
    private var authed: Session? = null

    init {
      scheduler.schedule({ if (authed == null && conn.isOpen) conn.close(4001, "handshake expirou") }, HANDSHAKE_TIMEOUT_S, TimeUnit.SECONDS)
    }

    fun onFrame(json: JSONObject) {
      authed?.let { handleFrame(it, json); return }
      try {
        when (json.optString("t")) {
          "hello" -> {
            check(card == null) { "hello repetido" }
            val c = IdentityCard.decodeVerified(json.getString("card"))
            val nI = json.getString("nonce")
            require(Crypto.unb64(nI).size == Handshake.NONCE_BYTES) { "nonce inválido" }
            val myCard = me.card()
            val nR = Crypto.b64(Crypto.randomBytes(Handshake.NONCE_BYTES))
            val sig = me.signWithDevice(Handshake.respTranscript(nI, nR, myCard.onion, c.onion))
            card = c; nonceI = nI; nonceR = nR
            conn.send(JSONObject().put("t", "welcome").put("card", myCard.encode()).put("nonce", nR).put("sig", sig).toString())
          }
          "auth" -> {
            val c = card ?: throw IllegalStateException("auth antes de hello")
            val ok = Handshake.verifyDeviceSig(c, Handshake.initTranscript(nonceI!!, nonceR!!, me.card().onion, c.onion), json.getString("sig"))
            require(ok) { "prova de identidade inválida" }
            val session = Session(PeerId(c.root, c.onion, c.name), { if (conn.isOpen) { conn.send(it); true } else false }, { conn.close(1001, "encerrando") })
            authed = session
            register(session, "entrada")
          }
          else -> throw IllegalStateException("frame antes da autenticação")
        }
      } catch (e: Exception) {
        events.log("handshake de entrada rejeitado: ${e.message}")
        conn.close(4003, "handshake inválido")
      }
    }

    fun onClose(reason: String?) {
      authed?.let { unregister(it, reason ?: "fechada") }
    }
  }

  // ---------------------------------------------------------------- comum

  private fun register(session: Session, how: String) {
    val root = session.peer.root
    sessions.put(root, session)?.takeIf { it !== session }?.close?.invoke()
    events.onPeerState(root, session.peer.onion, session.peer.name, "open", "autenticado ($how)")
    pending.remove(root)?.forEach { (_, frame) -> session.send(frame) }
  }

  private fun unregister(session: Session, reason: String) {
    if (sessions.remove(session.peer.root, session)) {
      events.onPeerState(session.peer.root, session.peer.onion, session.peer.name, "closed", reason)
    }
  }

  private fun handleFrame(session: Session, json: JSONObject) {
    when (json.optString("t")) {
      "msg" -> {
        val id = json.optString("id")
        if (id.isEmpty() || id.length > 64) return
        session.send(JSONObject().put("t", "ack").put("id", id).toString())
        if (!remember(id)) return // duplicata (reenvio) — confirma de novo, mas não exibe
        events.onInboundMessage(session.peer, id, json.optString("text").take(Wire.MAX_TEXT_CHARS), json.optLong("ts"))
      }
      "ack" -> {
        val id = json.optString("id")
        val t0 = sentAt.remove(id) ?: return
        events.onDelivered(session.peer.root, id, System.currentTimeMillis() - t0)
      }
    }
  }

  private fun remember(id: String): Boolean = synchronized(seenIds) {
    if (!seenIds.add(id)) return false
    if (seenIds.size > 2000) seenIds.iterator().let { it.next(); it.remove() }
    true
  }

  companion object {
    const val MAX_ATTEMPTS = 3
    val RETRY_DELAYS_S = longArrayOf(2, 5)
    const val HANDSHAKE_TIMEOUT_S = 30L
  }
}

/** Servidor local atrás do Onion Service (escuta só em 127.0.0.1). */
internal class PeerServer(port: Int, private val hub: () -> PeerHub?, private val events: PeerEvents) :
  WebSocketServer(InetSocketAddress("127.0.0.1", port)) {

  private val inbound = ConcurrentHashMap<ServerConn, PeerHub.Inbound>()

  init {
    isReuseAddr = true
    connectionLostTimeout = 60
  }

  override fun onStart() = events.log("servidor local pronto em 127.0.0.1:$port")

  override fun onOpen(conn: ServerConn, handshake: ClientHandshake) {
    val h = hub()
    if (h == null) { conn.close(1013, "nó não está pronto"); return }
    inbound[conn] = h.Inbound(conn)
  }

  override fun onClose(conn: ServerConn, code: Int, reason: String?, remote: Boolean) {
    inbound.remove(conn)?.onClose(reason)
  }

  override fun onMessage(conn: ServerConn, message: String) {
    val json = Wire.parse(message)
    if (json == null) { conn.close(1009, "frame inválido"); return }
    inbound[conn]?.onFrame(json)
  }

  override fun onError(conn: ServerConn?, ex: Exception) {
    events.log("erro no servidor local: ${ex.message}")
  }
}
