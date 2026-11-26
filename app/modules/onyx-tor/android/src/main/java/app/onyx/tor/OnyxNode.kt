package app.onyx.tor

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.os.IBinder
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import app.onyx.tor.e2ee.E2ee
import app.onyx.tor.e2ee.SignalStore
import app.onyx.tor.identity.IdentityCard
import app.onyx.tor.identity.IdentityStore
import net.freehaven.tor.control.TorControlCommands
import net.freehaven.tor.control.TorControlConnection
import org.torproject.jni.TorService
import java.net.ServerSocket
import java.util.concurrent.Executors

/**
 * Orquestra: identidade -> Tor (TorService) -> servidor local -> Onion Service -> sessões autenticadas.
 *
 * Estados expostos ao JS:
 *   off -> starting (Tor conectando) -> publishing (onion + bootstrap até 100%) -> ready
 *   stopping / error
 *
 * O nó vive enquanto o processo do app estiver vivo (serviço "bound").
 * Foreground Service: ver docs/decisions/0007.
 */
internal class OnyxNode(
  private val context: Context,
  private val emit: (event: String, body: Map<String, Any?>) -> Unit
) : PeerEvents, LocalIdentity {

  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "onyx-node") }
  private val vault = KeyVault(context)
  val identity = IdentityStore(context, vault)

  /** Estado do protocolo Signal, em arquivo próprio cifrado pelo Keystore. */
  private val signalVault = KeyVault(context, "onyx_signal")
  @Volatile private var e2eeInstance: E2ee? = null

  @Synchronized
  fun e2ee(): E2ee = e2eeInstance ?: E2ee(SignalStore(signalVault) { root ->
    emit("onE2ee", mapOf("root" to root, "state" to "identity-changed", "detail" to "a chave de criptografia do contato mudou"))
  }).also { e2eeInstance = it }

  /** Ao apagar a identidade, as chaves e sessões Signal também somem. */
  @Synchronized
  fun wipeE2ee() {
    signalVault.clear()
    e2eeInstance = null
  }

  /** Número de segurança com o contato (null se ainda não houve sessão). */
  fun safetyNumber(root: String): String? {
    val mine = identity.rootPublic() ?: return null
    return e2ee().safetyNumber(mine, root)
  }

  @Volatile private var status = "off"
  @Volatile private var detail: String? = null
  @Volatile private var onion: String? = null
  @Volatile private var socksPort = 0
  @Volatile private var startedAt = 0L
  @Volatile private var cachedCard: IdentityCard? = null

  /** Chave pública do cartório de @username = raiz do supernó (vem do app.json via JS). */
  @Volatile var registryKey: String? = null
  /** .onion do supernó (sem sufixo). Junto com registryKey, liga a mailbox (ADR 0016). */
  @Volatile var supernodeOnion: String? = null

  private val supernodeLink = SupernodeLink({ hub }) {
    val o = supernodeOnion
    val k = registryKey
    if (o != null && k != null) o to k else null
  }
  @Volatile private var mailbox: MailboxService? = null

  /** Filas duráveis (saída com novas tentativas; entrada até o JS gravar) — ADR 0017. */
  private val queueVault = KeyVault(context, "onyx_queue")
  private val queue = DurableQueue(queueVault)
  private val outbox = OutboxScheduler(queue, { hub }, this).also { it.start() }

  private var torService: TorService? = null
  private var server: PeerServer? = null
  @Volatile private var hub: PeerHub? = null
  private var bound = false

  private val connection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
      torService = (binder as TorService.LocalBinder).service
      log("TorService conectado; aguardando bootstrap")
    }

    override fun onServiceDisconnected(name: ComponentName) {
      torService = null
      setStatus("error", "TorService desconectado")
    }
  }

  private val statusReceiver = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
      val torStatus = intent.getStringExtra(TorService.EXTRA_STATUS) ?: return
      log("tor: $torStatus")
      when (torStatus) {
        TorService.STATUS_STARTING -> setStatus("starting", "conectando à rede Tor")
        TorService.STATUS_ON -> worker.execute { publishOnion() }
        TorService.STATUS_STOPPING -> setStatus("stopping", null)
        TorService.STATUS_OFF -> if (status != "off") setStatus("off", null)
      }
    }
  }

  fun start() {
    check(identity.exists()) { "crie ou restaure uma identidade antes de iniciar o nó" }
    if (bound) return
    startedAt = System.currentTimeMillis()
    setStatus("starting", "iniciando Tor")
    LocalBroadcastManager.getInstance(context)
      .registerReceiver(statusReceiver, IntentFilter(TorService.ACTION_STATUS))
    bound = context.bindService(Intent(context, TorService::class.java), connection, Context.BIND_AUTO_CREATE)
    if (!bound) setStatus("error", "não foi possível iniciar o TorService")
  }

  fun stop() {
    worker.execute {
      mailbox?.stop(); mailbox = null
      supernodeLink.failAll("nó encerrado")
      hub?.closeAll(); hub = null
      try { server?.stop(1000) } catch (_: Exception) {}
      server = null
      onion = null
      cachedCard = null
    }
    if (bound) {
      try { LocalBroadcastManager.getInstance(context).unregisterReceiver(statusReceiver) } catch (_: Exception) {}
      try { context.unbindService(connection) } catch (_: Exception) {}
      bound = false
    }
    torService = null
    setStatus("off", null)
  }

  fun connect(root: String, onionInput: String) {
    val peerOnion = Wire.normalizeOnion(onionInput) ?: throw IllegalArgumentException("endereço .onion v3 inválido")
    requireHub().connect(root, peerOnion)
  }

  fun sendFrame(root: String, onionInput: String, frame: String) {
    val peerOnion = Wire.normalizeOnion(onionInput) ?: throw IllegalArgumentException("endereço .onion v3 inválido")
    requireHub().sendFrame(root, peerOnion, frame)
  }

  /** Salva o certificado do próprio @username (verificado) e reemite o cartão. */
  fun setUsernameCert(cert: String) {
    val key = registryKey ?: throw IllegalStateException("cartório não configurado")
    identity.setUsernameCert(cert, key)
    cachedCard = null
  }

  /**
   * Coloca a mensagem na fila durável e tenta entregar. Funciona mesmo com o nó ainda subindo:
   * a mensagem sai quando ele ficar pronto. Retorna o id da mensagem.
   */
  fun send(root: String, onionInput: String, text: String): String {
    val peerOnion = Wire.normalizeOnion(onionInput) ?: throw IllegalArgumentException("endereço .onion v3 inválido")
    val id = java.util.UUID.randomUUID().toString()
    val now = System.currentTimeMillis()
    val body = org.json.JSONObject().put("text", text.take(Wire.MAX_TEXT_CHARS)).put("ts", now).toString().toByteArray(Charsets.UTF_8)
    outbox.enqueue(DurableQueue.Out(id, root, peerOnion, body, now))
    return id
  }

  /** Ids ainda na fila de saída (nem entregues, nem guardados numa mailbox). */
  fun outboxIds(): List<String> = queue.allOut().map { it.id }

  /** Mensagens recebidas que o JS ainda não confirmou ter gravado. */
  fun pendingInbound(): List<Map<String, Any?>> = queue.allIn()

  fun ackInbound(ids: List<String>) = ids.forEach(queue::removeIn)

  /** Ao apagar a identidade, as filas também somem. */
  fun wipeQueues() = queueVault.clear()

  private fun queued(root: String, ids: List<String>, reason: String) {
    ids.forEach(outbox::released)
    emit("onQueued", mapOf("root" to root, "ids" to ids, "reason" to reason))
  }

  /** Cartão assinado deste aparelho (exige o nó pronto, pois inclui o .onion). */
  fun myCard(): String = card().encode()

  fun snapshot(): Map<String, Any?> = mapOf(
    "status" to status,
    "detail" to detail,
    "onion" to onion,
    "socksPort" to socksPort,
    "torVersion" to TorService.VERSION_NAME,
  )

  fun databaseKey(): String = synchronized(vault) {
    vault.get(VAULT_DB_KEY) ?: app.onyx.tor.identity.Crypto.randomBytes(32)
      .joinToString("") { "%02x".format(it) }
      .also { vault.put(VAULT_DB_KEY, it) }
  }

  /** Ao trocar nome/identidade, o cartão precisa ser reemitido. */
  fun invalidateCard() {
    cachedCard = null
  }

  private fun requireHub(): PeerHub = hub ?: throw IllegalStateException("nó ainda não está pronto")

  // ------------------------------------------------------- LocalIdentity

  override fun card(): IdentityCard {
    cachedCard?.let { return it }
    val myOnion = onion ?: throw IllegalStateException("nó ainda não publicou o .onion")
    return identity.issueCard(myOnion).also { cachedCard = it }
  }

  override fun signWithDevice(message: ByteArray): String = identity.signWithDevice(message)

  // ------------------------------------------------------------ publicação

  /** Executa no worker: sobe o servidor local, publica o Onion Service e espera o bootstrap. */
  private fun publishOnion() {
    if (onion != null) { setStatus("ready", null); return }
    val tor = torService
    val control = tor?.torControlConnection
    if (tor == null || control == null) {
      setStatus("error", "controle do Tor indisponível"); return
    }
    try {
      setStatus("publishing", "publicando serviço onion")
      socksPort = tor.socksPort

      val localPort = ServerSocket(0).use { it.localPort }
      server = PeerServer(localPort, { hub }, this).also { it.start() }

      // Chave persistente => o .onion é o mesmo entre execuções.
      val savedKey = vault.get(VAULT_ONION_KEY)
      val result = control.addOnion(savedKey ?: "NEW:ED25519-V3", mapOf(80 to "127.0.0.1:$localPort"))
      result[TorControlCommands.HS_PRIVKEY]?.let { vault.put(VAULT_ONION_KEY, it) }
      val address = result[TorControlCommands.HS_ADDRESS] ?: throw IllegalStateException("tor não retornou endereço")

      onion = address
      hub = PeerHub(socksPort, this, e2ee(), this) { registryKey }
      watchTorEvents(control)
      // TorService sinaliza ON no primeiro circuito, antes do bootstrap terminar.
      // Conectar a .onion com bootstrap incompleto pode demorar muito; esperamos os 100%.
      waitForBootstrap(control)
      val secs = (System.currentTimeMillis() - startedAt) / 1000.0
      mailbox = MailboxService(
        supernodeLink, ::e2ee, this, { hub }, { registryKey }, this,
        onStored = { root, ids ->
          ids.forEach(outbox::done)
          emit("onStored", mapOf("root" to root, "ids" to ids, "via" to "supernode"))
        },
        onDepositFailed = { root, ids, reason -> queued(root, ids, reason) },
      ).also { it.start() }
      setStatus("ready", "pronto em %.1f s".format(secs))
      outbox.retrySoon() // mensagens enviadas enquanto o nó estava desligado
    } catch (e: Exception) {
      setStatus("error", e.message ?: e.javaClass.simpleName)
    }
  }

  private fun waitForBootstrap(control: TorControlConnection) {
    val deadline = System.currentTimeMillis() + 180_000
    var last = -1
    while (System.currentTimeMillis() < deadline) {
      val phase = try { control.getInfo("status/bootstrap-phase") } catch (e: Exception) { null } ?: ""
      val progress = Regex("PROGRESS=(\\d+)").find(phase)?.groupValues?.get(1)?.toIntOrNull() ?: 0
      if (progress != last) {
        last = progress
        val summary = Regex("SUMMARY=\"([^\"]*)\"").find(phase)?.groupValues?.get(1) ?: ""
        setStatus("publishing", "rede Tor $progress% $summary".trim())
      }
      if (progress >= 100) return
      Thread.sleep(1000)
    }
    log("bootstrap não chegou a 100% em 180 s; seguindo assim mesmo")
  }

  /** Loga eventos de descritores onion (publicação do nosso e busca dos peers). */
  private fun watchTorEvents(control: TorControlConnection) {
    control.addRawEventListener { keyword, data ->
      if (keyword == TorControlCommands.EVENT_HS_DESC && data != null) {
        val parts = data.split(" ")
        val action = parts.getOrNull(0) ?: "?"
        val addr = parts.getOrNull(1)?.take(8) ?: "?"
        val reason = Regex("REASON=(\\S+)").find(data)?.groupValues?.get(1)
        if (action != "UPLOAD" && action != "REQUESTED") {
          log("descritor $action $addr…" + (reason?.let { " ($it)" } ?: ""))
        }
      }
    }
    try {
      control.setEvents(listOf(TorControlCommands.EVENT_STATUS_CLIENT, TorControlCommands.EVENT_HS_DESC))
    } catch (e: Exception) {
      log("não foi possível assinar eventos do Tor: ${e.message}")
    }
  }

  private fun setStatus(s: String, d: String?) {
    status = s; detail = d
    emit("onStatus", snapshot())
  }

  // ---------------------------------------------------------- PeerEvents

  override fun onInboundMessage(peer: PeerId, id: String, text: String, ts: Long) {
    val record = mapOf(
      "id" to id, "root" to peer.root, "onion" to peer.onion, "name" to peer.name, "username" to peer.username, "text" to text,
      "sentAt" to ts.toDouble(), "receivedAt" to System.currentTimeMillis().toDouble(),
    )
    queue.putIn(id, record) // durável até o JS confirmar (ackInbound)
    emit("onMessage", record)
  }

  override fun onDelivered(root: String, id: String, rttMs: Long) {
    outbox.done(id)
    emit("onDelivery", mapOf("root" to root, "id" to id, "rttMs" to rttMs.toDouble()))
  }

  override fun onPeerState(root: String?, onion: String?, name: String?, state: String, detail: String?, username: String?) {
    if (supernodeLink.isSupernode(root)) {
      if (state == "failed") supernodeLink.failAll("supernó offline")
      if (state == "open") {
        mailbox?.fetchSoon()
        outbox.retrySoon() // supernó voltou: o que falhou no depósito tenta de novo
      }
    } else if (root != null && state == "open") {
      if (!onion.isNullOrEmpty()) queue.updateOnion(root, onion)
      outbox.retrySoon(root) // a pessoa voltou: entrega direta do que estava na fila
    }
    emit("onPeer", mapOf("root" to root, "onion" to onion, "name" to name, "username" to username, "state" to state, "detail" to detail))
  }

  override fun onFrame(root: String, frame: org.json.JSONObject) {
    if (supernodeLink.onFrame(root, frame)) return // resposta para o cliente nativo (mailbox)
    emit("onFrame", mapOf("root" to root, "frame" to frame.toString()))
  }

  override fun onE2ee(root: String, state: String, detail: String?) {
    emit("onE2ee", mapOf("root" to root, "state" to state, "detail" to detail))
  }

  override fun onSendFailed(root: String, ids: List<String>, reason: String) {
    ids.forEach(outbox::done) // falha definitiva (ex.: cifra) ou validade vencida
    emit("onSendFailed", mapOf("root" to root, "ids" to ids, "reason" to reason))
  }

  override fun onUndeliverable(root: String, msgs: List<Pair<String, ByteArray>>, reason: String) {
    val m = mailbox
    if (m != null && supernodeLink.configured && !supernodeLink.isSupernode(root)) {
      m.deposit(root, msgs, reason)
    } else {
      // Sem mailbox: continua na fila e tenta a entrega direta de novo mais tarde.
      queued(root, msgs.map { it.first }, reason)
    }
  }

  /** Busca a caixa agora (ex.: app voltou ao primeiro plano). */
  fun fetchMailbox() {
    mailbox?.fetchSoon()
  }

  override fun log(line: String) {
    emit("onLog", mapOf("line" to line, "at" to System.currentTimeMillis().toDouble()))
  }

  private companion object {
    const val VAULT_ONION_KEY = "onion_service_key"
    const val VAULT_DB_KEY = "database_key_v1"
  }
}
