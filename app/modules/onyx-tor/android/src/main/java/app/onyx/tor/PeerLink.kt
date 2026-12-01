package app.onyx.tor

import app.onyx.tor.e2ee.E2ee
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
 * Protocolo da FASE 2 (frames JSON sobre WebSocket, via Onion Service).
 *
 * 1) Handshake de identidade (ver identity/Handshake.kt):
 *      hello / welcome / auth
 * 2) Sessão Signal (dentro da sessão autenticada), se ainda não existir:
 *      {"t":"bundle-req"}
 *      {"t":"bundle","b":{...},"idsig":"<sig do aparelho sobre a chave Signal>"}
 * 3) Mensagens cifradas ponta a ponta (libsignal):
 *      {"t":"msg","id":"<uuid>","ty":2|3,"ct":"<b64>"}     conteúdo: {"text","ts"} com padding
 *      {"t":"ack","id":"<uuid>"}
 *      {"t":"nack","id":"<uuid>","reason":"..."}            destino não conseguiu decifrar
 *    Conteúdo cifrado: {"text","ts"} (mensagem), {"k":"rcpt","ids":[...]} (recibo de entrega) ou
 *    {"k":"mbx-…",…} (controle da mailbox de amigos, ADR 0018 — nunca aparece na conversa).
 * 4) Destino inalcançável: as mensagens vão para a mailbox (MailboxService, ADR 0016).
 *
 * O transporte do Tor continua por baixo (defesa em profundidade).
 */
internal object Wire {
  // Respostas do supernó (mbox.fetch) podem ter ~400 KB. O texto de cada mensagem continua limitado.
  const val MAX_FRAME_CHARS = 1024 * 1024
  const val MAX_TEXT_CHARS = 4000
  private val ONION = Regex("^[a-z2-7]{56}$")

  fun normalizeOnion(input: String): String? {
    val host = input.trim().lowercase().removePrefix("ws://").removePrefix("http://")
      .substringBefore('/').removeSuffix(".onion")
    return if (ONION.matches(host)) host else null
  }

  fun parse(text: String): JSONObject? =
    if (text.length > MAX_FRAME_CHARS) null else try { JSONObject(text) } catch (e: Exception) { null }

  fun signalIdBytes(identityKeyB64: String) = "onyx-signal-id-v1|$identityKeyB64".toByteArray(Charsets.US_ASCII)
}

/** Identidade de um peer já autenticado pelo handshake. */
internal data class PeerId(val root: String, val onion: String, val name: String, val device: String, val username: String?)

internal interface PeerEvents {
  fun onInboundMessage(peer: PeerId, id: String, text: String, ts: Long)
  fun onDelivered(root: String, id: String, rttMs: Long)
  fun onPeerState(root: String?, onion: String?, name: String?, state: String, detail: String?, username: String? = null)
  fun onSendFailed(root: String, ids: List<String>, reason: String)
  /** Mensagens (id, conteúdo) que não chegaram direto: o nó tenta a mailbox (ADR 0016). */
  fun onUndeliverable(root: String, msgs: List<Pair<String, ByteArray>>, reason: String)
  fun onE2ee(root: String, state: String, detail: String?)
  /** Mensagem de controle cifrada (corpo com "k", ex.: pedidos de mailbox — ADR 0018). Já deduplicada. */
  fun onControl(root: String, body: JSONObject)
  /** Frame de tipo não tratado aqui (ex.: respostas "rpc-r" do supernó) — repassado ao JS. */
  fun onFrame(root: String, frame: JSONObject)
  fun log(line: String)
}

/** O que a camada de rede precisa da identidade local. */
internal interface LocalIdentity {
  fun card(): IdentityCard
  fun signWithDevice(message: ByteArray): String
}

/**
 * Gerencia sessões autenticadas (entrada e saída), sessões Signal, fila de envio e reconexão.
 * Sessões são indexadas pela chave RAIZ do peer.
 */
internal class PeerHub(
  socksPort: Int,
  private val me: LocalIdentity,
  private val e2ee: E2ee,
  private val events: PeerEvents,
  /** Chave do cartório para verificar @username nos cartões (null = não configurado). */
  private val registryKey: () -> String?,
) {
  private class Session(val peer: PeerId, val send: (String) -> Boolean, val close: () -> Unit)
  /** sends = vezes que foi cifrada/enviada; resets = vezes que o destino não decifrou (nack). */
  private class Outgoing(val id: String, val plaintext: ByteArray, var sends: Int = 0, var resets: Int = 0)
  /** Mensagem enviada aguardando ack — lembra POR QUAL conexão saiu. */
  private class InFlight(val root: String, val msg: Outgoing, val session: Session, val sendNo: Int)

  private val sessions = ConcurrentHashMap<String, Session>()
  private val outbox = ConcurrentHashMap<String, MutableList<Outgoing>>() // root -> a cifrar/enviar
  private val rawOutbox = ConcurrentHashMap<String, MutableList<String>>() // root -> frames sem E2EE (ex.: RPC do supernó)
  private val inFlight = ConcurrentHashMap<String, InFlight>() // id -> envio aguardando ack
  private val bundleRequested = ConcurrentHashMap<String, Long>()
  private val dialing = ConcurrentHashMap<String, Boolean>()
  private val sentAt = ConcurrentHashMap<String, Long>()
  /** root -> quando a última tentativa de conexão direta falhou (evita esperar de novo). */
  private val recentFailure = ConcurrentHashMap<String, Long>()
  private val seenIds = Collections.synchronizedSet(LinkedHashSet<String>())
  private val scheduler = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "onyx-peers") }
  /** Toda operação Signal roda aqui, em ordem (o ratchet muda a cada mensagem). */
  private val crypto = Executors.newSingleThreadExecutor { r -> Thread(r, "onyx-crypto") }

  private val http = OkHttpClient.Builder()
    // Com proxy SOCKS o OkHttp não resolve DNS localmente: o .onion vai para o Tor.
    .proxy(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", socksPort)))
    // Conexão a .onion travada costuma funcionar ao tentar de novo (novo circuito).
    .connectTimeout(45, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(30, TimeUnit.SECONDS)
    .build()

  // ------------------------------------------------------------------ envio

  fun connect(root: String, onion: String) {
    if (sessions.containsKey(root)) return
    dial(root, onion, attempt = 1)
  }

  /**
   * Tenta entregar uma mensagem da fila durável (OutboxScheduler). Idempotente por id: se ela já
   * está na fila interna ou aguardando ack, não faz nada. O destino descarta duplicatas pelo id.
   */
  fun sendExisting(root: String, onion: String, id: String, body: ByteArray) {
    val now = System.currentTimeMillis()
    if (inFlight.containsKey(id)) return
    outbox[root]?.let { q -> if (synchronized(q) { q.any { it.id == id } }) return }
    sentAt.putIfAbsent(id, now)
    val failedAt = recentFailure[root]
    if (!sessions.containsKey(root) && failedAt != null && now - failedAt < RECENT_FAILURE_MS) {
      // Destino falhou há pouco: vai direto para a mailbox em vez de esperar ~2 min de tentativas.
      events.onUndeliverable(root, listOf(id to body), "destinatário offline")
      return
    }
    outbox.getOrPut(root) { Collections.synchronizedList(mutableListOf()) }.add(Outgoing(id, body))
    if (sessions.containsKey(root)) flush(root) else dial(root, onion, attempt = 1)
  }

  fun hasE2eeSession(root: String): Boolean = e2ee.hasSession(root)

  /**
   * Envia um frame JSON "cru" (sem E2EE) pela sessão autenticada — usado para o RPC do supernó.
   * Tipos reservados ao protocolo não podem ser enviados por aqui.
   */
  fun sendFrame(root: String, onion: String, frame: String) {
    val t = Wire.parse(frame)?.optString("t") ?: throw IllegalArgumentException("frame inválido")
    require(t !in RESERVED_TYPES) { "tipo de frame reservado: $t" }
    val s = sessions[root]
    if (s == null || !s.send(frame)) {
      rawOutbox.getOrPut(root) { Collections.synchronizedList(mutableListOf()) }.add(frame)
      dial(root, onion, attempt = 1)
    }
  }

  fun closeAll() {
    sessions.values.forEach { it.close() }
    sessions.clear(); outbox.clear(); rawOutbox.clear(); dialing.clear(); bundleRequested.clear(); inFlight.clear()
    scheduler.shutdownNow()
    crypto.shutdown()
    http.dispatcher.executorService.shutdown()
  }

  /** Cifra e envia o que estiver na fila do peer (ou pede o bundle se não há sessão Signal). */
  private fun flush(root: String): Unit = crypto.execute {
    val session = sessions[root] ?: return@execute
    val queue = outbox[root] ?: return@execute
    if (queue.isEmpty()) return@execute
    if (!e2ee.hasSession(root)) {
      val last = bundleRequested[root]
      if (last == null || System.currentTimeMillis() - last > BUNDLE_RETRY_MS) {
        bundleRequested[root] = System.currentTimeMillis()
        events.onE2ee(root, "negotiating", null)
        session.send(JSONObject().put("t", "bundle-req").toString())
      }
      // Se o bundle não chegar (frame perdido), tenta de novo sozinho enquanto houver mensagens na fila.
      scheduler.schedule({ flush(root) }, BUNDLE_RETRY_MS + 1_000, TimeUnit.MILLISECONDS)
      return@execute
    }
    val batch = synchronized(queue) { queue.toList().also { queue.clear() } }
    for (m in batch) {
      if (m.sends >= MAX_SENDS) {
        events.onUndeliverable(root, listOf(m.id to m.plaintext), "sem confirmação depois de ${m.sends} tentativas")
        continue
      }
      try {
        val (type, ct) = e2ee.encrypt(root, m.plaintext)
        m.sends++
        val sendNo = m.sends
        inFlight[m.id] = InFlight(root, m, session, sendNo)
        if (!session.send(JSONObject().put("t", "msg").put("id", m.id).put("ty", type).put("ct", ct).toString())) {
          inFlight.remove(m.id)
          queue.add(m) // conexão caiu; volta para a fila
          continue
        }
        // Sem ack a tempo (frame ou ack perdidos): volta para a fila e reenvia. O destino descarta duplicatas pelo id.
        scheduler.schedule({
          val f = inFlight[m.id]
          if (f != null && f.sendNo == sendNo && inFlight.remove(m.id, f)) {
            events.log("sem confirmação de ${m.id.take(8)} em ${ACK_TIMEOUT_S}s — reenviando")
            requeue(root, listOf(m))
            flush(root)
          }
        }, ACK_TIMEOUT_S, TimeUnit.SECONDS)
      } catch (e: Exception) {
        events.log("falha ao cifrar: ${e.message}")
        events.onSendFailed(root, listOf(m.id), "falha ao cifrar: ${e.message}")
      }
    }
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
          val session = Session(
            PeerId(card.root, card.onion, card.name, card.device, IdentityCard.verifiedUsername(card, registryKey())),
            { webSocket.send(it) },
            { webSocket.close(1001, "encerrando") },
          )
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
          val msgs = outbox.remove(root)?.let { q -> synchronized(q) { q.map { it.id to it.plaintext } } }.orEmpty()
          rawOutbox.remove(root)
          recentFailure[root] = System.currentTimeMillis()
          events.onPeerState(root, onion, null, "failed", reason)
          if (msgs.isNotEmpty()) events.onUndeliverable(root, msgs, reason)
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
            val session = Session(
              PeerId(c.root, c.onion, c.name, c.device, IdentityCard.verifiedUsername(c, registryKey())),
              { if (conn.isOpen) { conn.send(it); true } else false },
              { conn.close(1001, "encerrando") },
            )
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
    recentFailure.remove(root)
    sessions.put(root, session)?.takeIf { it !== session }?.close?.invoke()
    events.onPeerState(root, session.peer.onion, session.peer.name, "open", "autenticado ($how)", session.peer.username)
    if (e2ee.hasSession(root)) events.onE2ee(root, "ready", null)
    rawOutbox.remove(root)?.let { frames -> synchronized(frames) { frames.forEach { session.send(it) } } }
    flush(root)
  }

  private fun unregister(session: Session, reason: String) {
    val root = session.peer.root
    if (sessions.remove(root, session)) {
      events.onPeerState(root, session.peer.onion, session.peer.name, "closed", reason, session.peer.username)
    }
    // Mensagens que saíram por ESTA conexão e não tiveram ack voltam para a fila — inclusive quando a
    // conexão foi substituída por outra (os dois lados discaram ao mesmo tempo). Antes elas se perdiam.
    val pending = inFlight.entries.filter { it.value.session === session }
    pending.forEach { inFlight.remove(it.key, it.value) }
    if (pending.isNotEmpty()) {
      requeue(root, pending.map { it.value.msg })
      if (sessions.containsKey(root)) flush(root)
    }
  }

  private fun requeue(root: String, msgs: List<Outgoing>) {
    val q = outbox.getOrPut(root) { Collections.synchronizedList(mutableListOf()) }
    synchronized(q) { q.addAll(0, msgs.filter { m -> q.none { it.id == m.id } }) }
  }

  private fun handleFrame(session: Session, json: JSONObject) {
    val root = session.peer.root
    when (json.optString("t")) {
      "bundle-req" -> crypto.execute {
        try {
          val b = e2ee.bundle()
          val idsig = me.signWithDevice(Wire.signalIdBytes(b.getString("ik")))
          session.send(JSONObject().put("t", "bundle").put("b", b).put("idsig", idsig).toString())
        } catch (e: Exception) {
          events.log("falha ao gerar bundle: ${e.message}")
        }
      }
      "bundle" -> crypto.execute {
        try {
          val b = json.getJSONObject("b")
          // A chave Signal precisa estar assinada pela chave de APARELHO que provou a identidade no handshake.
          val ok = Crypto.verify(Crypto.unb64(session.peer.device), Wire.signalIdBytes(b.getString("ik")), Crypto.unb64(json.getString("idsig")))
          require(ok) { "chave Signal não assinada pelo aparelho do contato" }
          e2ee.processBundle(root, b)
          bundleRequested.remove(root)
          events.onE2ee(root, "ready", "sessão criada")
          flush(root)
        } catch (e: Exception) {
          events.onE2ee(root, "error", e.message)
          events.log("bundle rejeitado: ${e.message}")
        }
      }
      "msg" -> {
        val id = json.optString("id")
        if (id.isEmpty() || id.length > 64) return
        crypto.execute {
          try {
            val plain = e2ee.decrypt(root, json.getInt("ty"), json.getString("ct"))
            val body = JSONObject(String(plain, Charsets.UTF_8))
            session.send(JSONObject().put("t", "ack").put("id", id).toString())
            if (body.optString("k") == "rcpt") {
              // Recibo de entrega de mensagens que foram pela mailbox.
              val ids = body.optJSONArray("ids")
              if (ids != null) for (i in 0 until ids.length()) events.onDelivered(root, ids.getString(i), -1)
              return@execute
            }
            if (!remember(id)) return@execute // duplicata — confirma de novo, mas não exibe
            events.onE2ee(root, "ready", null)
            if (body.optString("k").isNotEmpty()) { events.onControl(root, body); return@execute }
            events.onInboundMessage(session.peer, id, body.optString("text").take(Wire.MAX_TEXT_CHARS), body.optLong("ts"))
          } catch (e: org.signal.libsignal.protocol.DuplicateMessageException) {
            session.send(JSONObject().put("t", "ack").put("id", id).toString())
          } catch (e: Exception) {
            events.log("falha ao decifrar de ${session.peer.name}: ${e.javaClass.simpleName} ${e.message ?: ""}")
            session.send(JSONObject().put("t", "nack").put("id", id).put("reason", e.javaClass.simpleName).toString())
          }
        }
      }
      "ack" -> {
        val id = json.optString("id")
        inFlight.remove(id)
        val t0 = sentAt.remove(id) ?: return
        events.onDelivered(root, id, System.currentTimeMillis() - t0)
      }
      "nack" -> crypto.execute {
        // O destino não conseguiu decifrar (ex.: perdeu o estado da sessão). Recria a sessão e reenvia uma vez.
        val id = json.optString("id")
        val m = inFlight.remove(id)?.msg ?: return@execute
        events.log("destino não decifrou ($id): ${json.optString("reason")} — recriando sessão")
        e2ee.resetSession(root)
        m.resets++
        if (m.resets < MAX_CRYPTO_ATTEMPTS) {
          requeue(root, listOf(m))
          bundleRequested.remove(root)
          flush(root)
        } else {
          events.onSendFailed(root, listOf(id), "o destino não conseguiu decifrar")
        }
      }
      else -> events.onFrame(root, json)
    }
  }

  /** false = id já visto (duplicata). Compartilhado com a mailbox. */
  internal fun remember(id: String): Boolean = synchronized(seenIds) {
    if (!seenIds.add(id)) return false
    if (seenIds.size > 2000) seenIds.iterator().let { it.next(); it.remove() }
    true
  }

  companion object {
    const val MAX_ATTEMPTS = 3
    val RETRY_DELAYS_S = longArrayOf(2, 5)
    const val HANDSHAKE_TIMEOUT_S = 30L
    const val BUNDLE_RETRY_MS = 20_000L
    const val MAX_CRYPTO_ATTEMPTS = 2
    /** Reenvios por falta de ack antes de desistir. */
    const val MAX_SENDS = 5
    const val ACK_TIMEOUT_S = 25L
    /** Depois de falhar a conexão direta, novas mensagens vão direto para a mailbox por este tempo. */
    const val RECENT_FAILURE_MS = 3 * 60_000L
    private val RESERVED_TYPES = setOf("hello", "welcome", "auth", "bundle-req", "bundle", "msg", "ack", "nack")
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
