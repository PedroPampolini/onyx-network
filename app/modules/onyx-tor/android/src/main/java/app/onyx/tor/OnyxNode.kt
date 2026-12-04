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

  /** RPC autenticado com os supernós da rede que guardam a mailbox (ADR 0023: não existe supernó fixo). */
  private val supernodeLink = SupernodeLink { hub }
  @Volatile private var mailbox: MailboxService? = null
  @Volatile private var mailboxNodes: MailboxNodes? = null

  /** Filas duráveis (saída com novas tentativas; entrada até o JS gravar) — ADR 0017. */
  private val queueVault = KeyVault(context, "onyx_queue")
  private val queue = DurableQueue(queueVault)
  private val outbox = OutboxScheduler(queue, { hub }, this).also { it.start() }

  /** Mailbox de amigos (ADR 0018): segundo .onion, caixas que guardo e caixas que amigos me deram. */
  private val mbxVault = KeyVault(context, "onyx_mbx")
  private val hostStore = MailboxHost(KeyVault(context, "onyx_mbxhost"), java.io.File(context.noBackupFilesDir, "mbxhost"))
  @Volatile private var hostOnion: String? = null
  private var hostServer: MailboxHostServer? = null
  private val contactMailboxes = ContactMailboxes(
    mbxVault, hostStore,
    sendControl = { root, onion, body -> sendControl(root, onion, body) },
    cancelControl = { id -> outbox.done(id) },
    hostOnion = { hostOnion },
    onHostingChanged = { on -> worker.execute { if (on) startHosting() else stopHosting() } },
    log = { log(it) },
  )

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
      try { hostServer?.stop(1000) } catch (_: Exception) {}
      hostServer = null
      hostOnion = null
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

  /** O contato tem um .onion novo (cartão mais recente no supernó): redireciona a fila e tenta já. */
  // ------------------------------------------------------------ rede de supernós (ADR 0020, Fase 5.0b)

  private val netVault = KeyVault(context, "onyx_net")
  @Volatile private var netSeeds: List<String> = emptyList()
  @Volatile private var net: app.onyx.tor.net.NetClient? = null

  /** Sementes (app.json): qualquer supernó serve de entrada; os outros são descobertos e guardados. */
  fun setNetSeeds(list: List<String>) {
    netSeeds = list
    net?.setSeeds(list)
  }

  private fun requireNet() = net ?: throw IllegalStateException("rede ainda não está pronta (Tor iniciando)")

  /** Backup cifrado como registro assinado, gravado nos K supernós responsáveis por "backup:<raiz>". */
  fun netBackupPut(blob: String, ts: Long): Map<String, Any> {
    val rec = identity.signRecord("backup", ts, org.json.JSONObject().put("blob", blob))
    val p = requireNet().publish(listOf(rec))
    return mapOf("nodes" to p.nodes, "stored" to p.stored, "failed" to p.failed)
  }

  /** O backup mais novo entre os K responsáveis (assinatura e autor conferidos). null = não há. */
  fun netBackupGet(): Map<String, Any>? {
    val root = identity.rootPublic() ?: throw IllegalStateException("identidade não criada")
    val l = requireNet().latest("backup", root) ?: return null
    return mapOf(
      "blob" to l.rec.getJSONObject("body").getString("blob"),
      "ts" to l.rec.getLong("ts"),
      "nodes" to l.from,
      "stale" to l.stale,
    )
  }

  fun netStatus(): Map<String, Any> = mapOf("ready" to (net != null), "known" to (net?.knownCount() ?: 0), "seeds" to netSeeds.size)

  // ------------------------------------------------------------ 5a: perfil público e nome#tag (ADR 0021)

  @Volatile private var mineCancelled = false

  private fun myRoot() = identity.rootPublic() ?: throw IllegalStateException("identidade não criada")
  /** A tag é da chave E do nome de usuário (tag v2): uma prova guardada por nome. */
  private fun tagKey(name: String) = "net_tag_v2:" + myRoot() + ":" + name
  private fun profileKey() = "net_profile_v1:" + myRoot()

  private fun cleanName(input: String): String {
    val name = app.onyx.tor.net.Tag.normalizeName(input)
    require(app.onyx.tor.net.Tag.isValidName(name)) { "nome de usuário inválido: 3 a 20 de a-z, 0-9, _ e . (sem começar/terminar com ponto)" }
    return name
  }

  /** Tag já gerada para este nome de usuário (null = ainda não). Restaurar a frase e gerar de novo dá a mesma. */
  fun myTag(nameInput: String): Map<String, String>? {
    val name = runCatching { cleanName(nameInput) }.getOrNull() ?: return null
    return vault.get(tagKey(name))?.split('|')?.takeIf { it.size == 2 }?.let { mapOf("nonce" to it[0], "tag" to it[1]) }
  }

  /**
   * Prova de trabalho da tag deste nome de usuário (~30–60 s em média no aparelho mais lento; é sorteio, às vezes
   * leva mais). Emite onTagProgress {tries}. Determinística (nonces a partir de 0): mesma frase + mesmo nome = mesma tag.
   */
  fun mineTag(nameInput: String): Map<String, Any> {
    val name = cleanName(nameInput)
    myTag(name)?.let { return it + ("ms" to 0L) }
    val author = myRoot()
    mineCancelled = false
    val t0 = System.currentTimeMillis()
    val r = app.onyx.tor.net.Tag.mine(author, name, 0, onTry = { n -> emit("onTagProgress", mapOf("tries" to n)) }, cancelled = { mineCancelled })
      ?: throw IllegalStateException("cancelado")
    vault.put(tagKey(name), "${r.first}|${r.second}")
    val ms = System.currentTimeMillis() - t0
    log("tag gerada: $name#${r.second} em ${ms / 1000.0} s")
    return mapOf("nonce" to r.first, "tag" to r.second, "ms" to ms)
  }

  fun cancelMineTag() { mineCancelled = true }

  /** O perfil que este aparelho publicou por último (para mostrar offline). */
  fun myProfile(): Map<String, Any?>? = vault.get(profileKey())?.let { org.json.JSONObject(it).toMap() }

  /**
   * Publica perfil + nome no índice (+ saída do nome antigo) + cartão (+ foto nova) nos K responsáveis de cada um.
   * photo: hash de uma foto já publicada, ou "" (sem foto); photoData/photoMime: foto nova (base64url).
   */
  fun publishProfile(nameInput: String, display: String, bio: String, photo: String, photoData: String?, photoMime: String?): Map<String, Any> {
    val name = cleanName(nameInput)
    val t = myTag(name) ?: throw IllegalStateException("gere a tag deste nome de usuário primeiro")
    val now = System.currentTimeMillis()
    val recs = ArrayList<org.json.JSONObject>()
    var photoHash = photo
    if (photoData != null) {
      val blob = identity.signRecord("blob", now, org.json.JSONObject().put("mime", photoMime ?: "image/jpeg").put("data", photoData))
      photoHash = app.onyx.tor.net.NetRecords.blobHash(photoData)
      recs += blob
    }
    val prev = myProfile()
    val prevName = prev?.get("name") as? String
    if (prevName != null && prevName != name) {
      // Saída do nome antigo: leva a prova DAQUELE nome (a tag é da chave + nome).
      recs += identity.signRecord("name", now, org.json.JSONObject().put("name", prevName)
        .put("tag", prev["tag"]).put("nonce", prev["nonce"]).put("active", false))
    }
    recs += identity.signRecord("name", now, org.json.JSONObject().put("name", name).put("tag", t["tag"]).put("nonce", t["nonce"]).put("active", true))
    val body = org.json.JSONObject()
      .put("name", name).put("display", display.replace(Regex("[\\x00-\\x1f\\x7f]"), " ").trim().take(40))
      .put("bio", bio.replace(Regex("[\\x00-\\x09\\x0b-\\x1f\\x7f]"), " ").take(300)).put("photo", photoHash)
      .put("tag", t["tag"]).put("nonce", t["nonce"])
    recs += identity.signRecord("profile", now, body)
    val c = card()
    recs += identity.signRecord("card", c.issuedAt, org.json.JSONObject().put("card", c.encode()))
    val p = requireNet().publish(recs)
    if (p.nodes.isEmpty()) throw IllegalStateException("nenhum supernó aceitou o perfil (${p.failed.joinToString()})")
    vault.put(profileKey(), org.json.JSONObject(body.toString()).put("ts", now).toString())
    return mapOf("nodes" to p.nodes, "failed" to p.failed, "name" to name, "tag" to t["tag"]!!, "photo" to photoHash)
  }

  // ------------------------------------------------------------ 5c: meu log (posts) e leitura de logs alheios

  private fun logKey() = "net_log_v1:" + myRoot()

  /**
   * Onde o meu log parou (seq, hash da última entrada). Aparelho novo/restaurado: continua da cabeça que está na
   * rede — nunca recomeça do #1 por engano (isso criaria um "garfo": duas entradas diferentes com o mesmo número).
   * Se nenhum responsável responder, falha em vez de chutar.
   */
  private fun myLogState(): Pair<Long, String> {
    vault.get(logKey())?.split('|')?.takeIf { it.size == 2 }?.let { return it[0].toLong() to it[1] }
    val h = try {
      requireNet().head(myRoot())
    } catch (e: app.onyx.tor.net.NetClient.LogError) {
      throw IllegalStateException("não deu para ler o seu log na rede (${e.message}); tente de novo em instantes")
    }
    val st = h?.rec?.getJSONObject("body")?.let { it.getLong("seq") to it.getString("hash") } ?: (0L to "")
    vault.put(logKey(), "${st.first}|${st.second}")
    return st
  }

  /**
   * Assina a próxima entrada + cabeça nova e (se `publish`) publica. O estado avança ANTES de publicar (o app guarda a
   * entrada e republica se falhar). Sem `publish`: só assina (rápido, sem rede) — o app põe na fila de envio.
   */
  @Synchronized
  private fun appendEntry(body: org.json.JSONObject, publish: Boolean = true): Map<String, Any> {
    val (seq, hash) = myLogState()
    val now = System.currentTimeMillis()
    val entry = identity.signRecord("entry", now, body.put("seq", seq + 1).put("prev", hash))
    val entryHash = app.onyx.tor.net.NetRecords.hash(entry)
    val head = identity.signRecord("head", now, org.json.JSONObject().put("seq", seq + 1).put("hash", entryHash))
    vault.put(logKey(), "${seq + 1}|$entryHash")
    if (!publish) {
      return mapOf("entry" to entry.toString(), "seq" to seq + 1, "hash" to entryHash, "ts" to now, "nodes" to emptyList<String>(), "failed" to emptyList<String>())
    }
    val p = try {
      requireNet().publish(listOf(entry, head))
    } catch (e: Exception) {
      app.onyx.tor.net.NetClient.Published(emptyList(), 0, listOf(e.message ?: "falha"))
    }
    return mapOf("entry" to entry.toString(), "seq" to seq + 1, "hash" to entryHash, "ts" to now, "nodes" to p.nodes, "failed" to p.failed)
  }

  fun publishPost(textInput: String): Map<String, Any> {
    val text = textInput.trim()
    require(text.isNotEmpty()) { "post vazio" }
    require(text.length <= 2000) { "post grande demais (máximo 2000 caracteres)" }
    return appendEntry(org.json.JSONObject().put("kind", "post").put("text", text))
  }

  /** Apagar = entrada "delete" assinada apontando para o hash do post. */
  fun deletePost(targetHash: String): Map<String, Any> {
    require(Regex("^[A-Za-z0-9_-]{43}$").matches(targetHash)) { "post inválido" }
    return appendEntry(org.json.JSONObject().put("kind", "delete").put("target", targetHash))
  }

  // ---- 5d: interações. A entrada mora no MEU log; o "ref" (assinado por mim) vai para o índice do post.

  private fun ref(kind: String, seq: Long, hash: String, to: String, toAuthor: String, text: String?, active: Boolean, ts: Long): org.json.JSONObject {
    val body = org.json.JSONObject().put("to", to).put("to_author", toAuthor).put("kind", kind).put("seq", seq).put("hash", hash).put("active", active)
    if (kind == "reply" && active && text != null) body.put("text", text)
    return identity.signRecord("ref", ts, body)
  }

  private fun withRef(r: Map<String, Any>, kind: String, to: String, toAuthor: String, text: String?, active: Boolean, seq: Long, hash: String): Map<String, Any> {
    val p = try {
      requireNet().publish(listOf(ref(kind, seq, hash, to, toAuthor, text, active, System.currentTimeMillis())))
    } catch (e: Exception) {
      app.onyx.tor.net.NetClient.Published(emptyList(), 0, listOf(e.message ?: "falha"))
    }
    return r + mapOf("refNodes" to p.nodes)
  }

  private val HASH43 = Regex("^[A-Za-z0-9_-]{43}$")

  fun reply(textInput: String, to: String, toAuthor: String): Map<String, Any> {
    val text = textInput.trim()
    require(text.isNotEmpty() && text.length <= 2000) { "resposta vazia ou grande demais (máximo 2000 caracteres)" }
    require(HASH43.matches(to) && HASH43.matches(toAuthor)) { "post inválido" }
    val r = appendEntry(org.json.JSONObject().put("kind", "reply").put("text", text).put("to", to).put("to_author", toAuthor))
    return withRef(r, "reply", to, toAuthor, text, true, r["seq"] as Long, r["hash"] as String)
  }

  fun like(to: String, toAuthor: String): Map<String, Any> {
    require(HASH43.matches(to) && HASH43.matches(toAuthor)) { "post inválido" }
    val r = appendEntry(org.json.JSONObject().put("kind", "like").put("to", to).put("to_author", toAuthor))
    return withRef(r, "like", to, toAuthor, null, true, r["seq"] as Long, r["hash"] as String)
  }

  /** Desfaz uma curtida/resposta minha: entrada "delete" no meu log + ref inativo no índice do post. */
  fun undoInteraction(kind: String, seq: Long, hash: String, to: String, toAuthor: String): Map<String, Any> {
    require(kind == "like" || kind == "reply") { "tipo inválido" }
    val r = deletePost(hash)
    return withRef(r, kind, to, toAuthor, null, false, seq, hash)
  }

  /**
   * Fila de envio: assina a entrada sem publicar (post, resposta, curtida ou apagar). O app guarda o registro e
   * publica depois com republishLog (que também reconstrói os "ref" das interações). Em `delete`, `to` é o alvo.
   */
  fun signEntry(kind: String, textInput: String?, to: String?, toAuthor: String?): Map<String, Any> {
    val body = org.json.JSONObject().put("kind", kind)
    when (kind) {
      "post", "reply" -> {
        val text = textInput?.trim().orEmpty()
        require(text.isNotEmpty() && text.length <= 2000) { "texto vazio ou grande demais (máximo 2000 caracteres)" }
        body.put("text", text)
        if (kind == "reply") {
          require(to != null && toAuthor != null && HASH43.matches(to) && HASH43.matches(toAuthor)) { "post inválido" }
          body.put("to", to).put("to_author", toAuthor)
        }
      }
      "like" -> {
        require(to != null && toAuthor != null && HASH43.matches(to) && HASH43.matches(toAuthor)) { "post inválido" }
        body.put("to", to).put("to_author", toAuthor)
      }
      "delete" -> {
        require(to != null && HASH43.matches(to)) { "alvo inválido" }
        body.put("target", to)
      }
      else -> throw IllegalArgumentException("tipo de entrada inválido: $kind")
    }
    return appendEntry(body, publish = false)
  }

  fun getRefs(to: String): List<Map<String, Any?>> = requireNet().refs(to).map {
    mapOf("author" to it.author, "kind" to it.kind, "seq" to it.seq, "hash" to it.hash, "text" to it.text, "ts" to it.ts)
  }

  /**
   * Republica as minhas entradas (guardadas pelo app) + uma cabeça nova assinada agora. Mantém as réplicas e cobre
   * publicações que falharam. Só aceita entradas desta raiz. O índice de interações é RECONSTRUÍDO a partir do log
   * (respostas/curtidas ativas, ou inativas se apagadas depois), então nunca fica para trás.
   */
  fun republishLog(entries: List<String>): Map<String, Any> {
    val (seq, hash) = myLogState()
    if (seq == 0L) return mapOf("nodes" to emptyList<String>(), "failed" to emptyList<String>(), "stored" to 0)
    val me = myRoot()
    val recs = entries.mapNotNull { runCatching { org.json.JSONObject(it) }.getOrNull() }
      .filter { app.onyx.tor.net.NetRecords.verify(it) && it.optString("author") == me && it.optString("type") == "entry" }
      .toMutableList()
    val now = System.currentTimeMillis()
    val deleted = recs.mapNotNull { it.getJSONObject("body").takeIf { b -> b.optString("kind") == "delete" }?.optString("target") }.toSet()
    for (e in recs.toList()) {
      val b = e.getJSONObject("body")
      val kind = b.optString("kind")
      if (kind != "reply" && kind != "like") continue
      val h = app.onyx.tor.net.NetRecords.hash(e)
      recs += ref(kind, b.getLong("seq"), h, b.getString("to"), b.getString("to_author"), b.optString("text").takeIf { b.has("text") }, h !in deleted, now)
    }
    recs += identity.signRecord("head", now, org.json.JSONObject().put("seq", seq).put("hash", hash))
    val p = requireNet().publish(recs)
    return mapOf("nodes" to p.nodes, "failed" to p.failed, "stored" to p.stored)
  }

  /** Lê o log de um autor a partir de `fromSeq`, com a corrente conferida (ver NetClient.readLog). */
  fun readLog(author: String, fromSeq: Long, knownHash: String, max: Int): Map<String, Any> {
    val r = try {
      requireNet().readLog(author, fromSeq, knownHash, max)
    } catch (e: app.onyx.tor.net.NetClient.LogError) {
      throw IllegalStateException(e.message ?: "log inválido")
    }
    return mapOf(
      "headSeq" to r.headSeq,
      "headHash" to r.headHash,
      "stale" to r.stale,
      "from" to r.from,
      "entries" to r.entries.map {
        mapOf(
          "seq" to it.seq, "hash" to it.hash, "prev" to it.prev, "kind" to it.kind, "text" to it.text, "target" to it.target,
          "ts" to it.ts, "deleted" to it.deleted,
          // Registro assinado (para o app guardar e poder republicar as PRÓPRIAS entradas depois de restaurar).
          "rec" to it.rec?.toString(),
        )
      },
    )
  }

  fun getProfile(author: String): Map<String, Any?>? {
    val l = requireNet().profile(author) ?: return null
    return l.rec.getJSONObject("body").toMap() + mapOf("author" to author, "ts" to l.rec.getLong("ts"), "nodes" to l.from)
  }

  /**
   * Aparelho restaurado pela frase: o cofre local começa vazio, mas o meu perfil continua na rede (assinado pela
   * minha raiz, com a prova da tag). Lê, confere e guarda o perfil e a tag, sem refazer a prova de trabalho.
   * null = não há perfil meu na rede. Se este aparelho já tem um perfil, devolve o local e não vai à rede.
   */
  fun recoverMyProfile(): Map<String, Any?>? {
    myProfile()?.let { return it + ("recovered" to false) }
    val author = myRoot()
    val l = requireNet().profile(author) ?: return null
    val body = l.rec.getJSONObject("body")
    val name = body.optString("name")
    val tag = body.optString("tag")
    val nonce = body.optString("nonce")
    // O NetClient já confere assinatura e prova; aqui confere de novo que é MEU e do nome que vou guardar.
    check(l.rec.optString("author") == author && app.onyx.tor.net.Tag.isValidName(name) && app.onyx.tor.net.Tag.verify(author, name, nonce, tag)) {
      "o perfil na rede não confere com esta identidade"
    }
    vault.put(tagKey(name), "$nonce|$tag")
    val saved = org.json.JSONObject(body.toString()).put("ts", l.rec.getLong("ts"))
    vault.put(profileKey(), saved.toString())
    log("perfil recuperado da rede: $name#$tag (${l.from.joinToString()})")
    return saved.toMap() + ("recovered" to true)
  }

  fun searchName(name: String): List<Map<String, Any>> =
    requireNet().searchName(name).map { mapOf("name" to it.name, "tag" to it.tag, "author" to it.author, "ts" to it.ts) }

  fun getCard(author: String): String? = requireNet().card(author)?.rec?.getJSONObject("body")?.getString("card")

  fun getBlob(hash: String): Map<String, String>? = requireNet().blob(hash)?.let { mapOf("mime" to it.getString("mime"), "data" to it.getString("data")) }

  private fun org.json.JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { k -> opt(k).takeIf { it != org.json.JSONObject.NULL } }

  fun updatePeerOnion(root: String, onionInput: String) {
    val o = Wire.normalizeOnion(onionInput) ?: throw IllegalArgumentException("endereço .onion v3 inválido")
    queue.updateOnion(root, o)
    outbox.retrySoon(root)
  }

  /** Ao apagar a identidade, as filas também somem. */
  fun wipeQueues() = queueVault.clear()

  private fun queued(root: String, ids: List<String>, reason: String) {
    ids.forEach(outbox::released)
    visible(ids)?.let { emit("onQueued", mapOf("root" to root, "ids" to it, "reason" to reason)) }
  }

  /** Mensagens de controle ("c-…") nunca vão para a conversa. null = nada a mostrar. */
  private fun visible(ids: List<String>): List<String>? = ids.filterNot { it.startsWith(CONTROL_PREFIX) }.ifEmpty { null }

  /** Mensagem de controle cifrada (pedido/lista de mailbox), pela fila durável como qualquer mensagem. */
  private fun sendControl(root: String, onion: String, body: org.json.JSONObject): String? {
    val o = Wire.normalizeOnion(onion) ?: return null
    val id = CONTROL_PREFIX + java.util.UUID.randomUUID().toString()
    outbox.enqueue(DurableQueue.Out(id, root, o, body.toString().toByteArray(Charsets.UTF_8), System.currentTimeMillis()))
    return id
  }

  // ------------------------------------------------------- mailbox de amigos

  fun setMailboxPolicy(hosting: Boolean, useContacts: Boolean, target: Int) =
    contactMailboxes.setPolicy(ContactMailboxes.Policy(hosting, useContacts, target))

  /** Contatos aceitos (raiz -> .onion): só eles podem ter caixa aqui e receber minha lista. */
  fun setMailboxFriends(friends: Map<String, String>) = contactMailboxes.setFriends(friends)

  fun mailboxStatus(): Map<String, Any?> = contactMailboxes.status()

  /** Ao apagar a identidade: caixas guardadas, credenciais e listas somem. */
  fun wipeMailboxes() {
    worker.execute { stopHosting() }
    contactMailboxes.wipe()
    mbxVault.clear()
    (mailboxNodes ?: MailboxNodes({ emptyList() }, netVault)).wipe() // histórico de supernós da minha caixa
  }

  /** Publica o .onion de mailbox (sem handshake de identidade). Roda no worker. */
  private fun startHosting() {
    if (hostOnion != null || hub == null) return
    val control = torService?.torControlConnection ?: return
    try {
      val port = ServerSocket(0).use { it.localPort }
      val srv = MailboxHostServer(port, hostStore) { log(it) }.also { it.start() }
      val saved = vault.get(VAULT_HOST_ONION_KEY)
      val result = control.addOnion(saved ?: "NEW:ED25519-V3", mapOf(80 to "127.0.0.1:$port"))
      result[TorControlCommands.HS_PRIVKEY]?.let { vault.put(VAULT_HOST_ONION_KEY, it) }
      hostServer = srv
      hostOnion = result[TorControlCommands.HS_ADDRESS] ?: throw IllegalStateException("tor não retornou endereço")
      log("mailbox para amigos publicada (endereço separado da identidade)")
      contactMailboxes.onHostReady()
    } catch (e: Exception) {
      log("não foi possível publicar a mailbox para amigos: ${e.message}")
    }
  }

  /** Remove o .onion de mailbox e apaga a chave (reativar gera endereço novo). */
  private fun stopHosting() {
    hostOnion?.let { addr ->
      try { torService?.torControlConnection?.delOnion(addr) } catch (e: Exception) { log("DEL_ONION: ${e.message}") }
    }
    hostOnion = null
    try { hostServer?.stop(1000) } catch (_: Exception) {}
    hostServer = null
    vault.remove(VAULT_HOST_ONION_KEY)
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

      // ADR 0019: o .onion é derivado da frase — o mesmo entre execuções E depois de restaurar.
      val derived = identity.onionKey()
      val result = if (derived != null) {
        vault.remove(VAULT_ONION_KEY) // chave aleatória das versões antigas: não é mais usada
        control.addOnion(derived.keyBlob, mapOf(80 to "127.0.0.1:$localPort"))
      } else {
        val savedKey = vault.get(VAULT_ONION_KEY)
        control.addOnion(savedKey ?: "NEW:ED25519-V3", mapOf(80 to "127.0.0.1:$localPort"))
          .also { r -> r[TorControlCommands.HS_PRIVKEY]?.let { vault.put(VAULT_ONION_KEY, it) } }
      }
      val address = result[TorControlCommands.HS_ADDRESS] ?: throw IllegalStateException("tor não retornou endereço")
      if (derived != null && address != derived.address) log("aviso: .onion publicado difere do derivado da frase")

      onion = address
      hub = PeerHub(socksPort, this, e2ee(), this)
      net = app.onyx.tor.net.NetClient(app.onyx.tor.net.TorNetTransport(socksPort), netVault, ::log).also { it.setSeeds(netSeeds) }
      watchTorEvents(control)
      // TorService sinaliza ON no primeiro circuito, antes do bootstrap terminar.
      // Conectar a .onion com bootstrap incompleto pode demorar muito; esperamos os 100%.
      waitForBootstrap(control)
      val secs = (System.currentTimeMillis() - startedAt) / 1000.0
      // Mailbox na rede (ADR 0023): a caixa de cada pessoa fica nos K supernós mais próximos de H("mbox:" + raiz).
      val boxNodes = MailboxNodes({ key ->
        val n = net ?: throw IllegalStateException("rede ainda não está pronta")
        n.lookup(key).map { SupernodeLink.Node(it.addr, it.key, it.name) }
      }, netVault).also { mailboxNodes = it }
      mailbox = MailboxService(
        supernodeLink, boxNodes, { net?.hasSeeds() == true },
        ::e2ee, this, { hub }, this, contactMailboxes, MailboxClient(socksPort),
        onStored = { root, ids, detail ->
          ids.forEach(outbox::done)
          visible(ids)?.let { emit("onStored", mapOf("root" to root, "ids" to it, "via" to "mailbox", "detail" to detail)) }
        },
        onDepositFailed = { root, ids, reason -> queued(root, ids, reason) },
        myRoot = { identity.rootPublic() ?: "" },
      ).also { it.start() }
      if (contactMailboxes.policy().hosting) startHosting()
      setStatus("ready", "pronto em %.1f s".format(secs))
      outbox.retrySoon() // mensagens enviadas enquanto o nó estava desligado
      contactMailboxes.tick()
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
    if (id.startsWith(CONTROL_PREFIX)) return
    emit("onDelivery", mapOf("root" to root, "id" to id, "rttMs" to rttMs.toDouble()))
  }

  override fun onPeerState(root: String?, onion: String?, name: String?, state: String, detail: String?, username: String?) {
    if (supernodeLink.isSupernode(root)) {
      if (state == "failed") supernodeLink.fail(root!!, "supernó offline")
      if (state == "open") {
        mailbox?.fetchIfStale()
        outbox.retrySoon() // supernó voltou: o que falhou no depósito tenta de novo
      }
      return // supernó não é contato: nada de conversa, fila ou aviso à interface
    } else if (root != null && state == "open") {
      if (!onion.isNullOrEmpty()) queue.updateOnion(root, onion)
      outbox.retrySoon(root) // a pessoa voltou: entrega direta do que estava na fila
      try { contactMailboxes.onPeerOpen(root) } catch (e: Exception) { log("mailbox de amigos: ${e.message}") }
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
    visible(ids)?.let { emit("onSendFailed", mapOf("root" to root, "ids" to it, "reason" to reason)) }
  }

  override fun onControl(root: String, body: org.json.JSONObject) {
    try {
      contactMailboxes.handleControl(root, body)
    } catch (e: Exception) {
      log("controle de mailbox de ${root.take(8)}… rejeitado: ${e.message}")
    }
  }

  override fun onUndeliverable(root: String, msgs: List<Pair<String, ByteArray>>, reason: String) {
    val m = mailbox
    if (m != null && !supernodeLink.isSupernode(root) && m.canDeposit(root)) {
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
    const val VAULT_HOST_ONION_KEY = "mailbox_onion_key"
    const val CONTROL_PREFIX = "c-"
  }
}
