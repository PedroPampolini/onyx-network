package app.onyx.tor

import app.onyx.tor.e2ee.KvStore
import app.onyx.tor.identity.Crypto
import org.java_websocket.WebSocket as ServerConn
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** Recusa definitiva de uma mailbox (token inválido, caixa desconhecida, cota). */
internal class MailboxRefused(message: String) : Exception(message)

/**
 * Lado ANFITRIÃO da mailbox de amigos (ADR 0018): guarda caixas de contatos aceitos.
 * Metadados das caixas (dono, hashes dos segredos) no KvStore cifrado; envelopes em arquivos
 * (já chegam cifrados ponta a ponta e selados para o dono).
 */
internal class MailboxHost(
  private val kv: KvStore,
  private val dir: File,
  private val now: () -> Long = System::currentTimeMillis,
) {
  data class Box(val id: String, val owner: String, val fetchHash: String, val depHash: String, val createdAt: Long)
  data class Grant(val box: String, val fetch: String, val dep: String)
  class Item(val id: String, val at: Long, val blob: String, val seq: Long = 0)

  @Synchronized
  fun boxes(): List<Box> = kv.keys(BOX).mapNotNull { k -> kv.get(k)?.let(::parseBox) }

  @Synchronized
  fun boxOf(owner: String): Box? = boxes().firstOrNull { it.owner == owner }

  /**
   * Concede (ou renova os segredos de) uma caixa para `owner`. null = sem espaço.
   * Renovar invalida o token antigo: o dono publica uma lista nova para os amigos.
   */
  @Synchronized
  fun grant(owner: String): Grant? {
    val existing = boxOf(owner)
    if (existing == null && boxes().size >= MAX_BOXES) return null
    val id = existing?.id ?: Crypto.b64(Crypto.randomBytes(16))
    val fetch = Crypto.b64(Crypto.randomBytes(32))
    val dep = Crypto.b64(Crypto.randomBytes(32))
    putBox(Box(id, owner, hash(fetch), hash(dep), existing?.createdAt ?: now()))
    return Grant(id, fetch, dep)
  }

  /** Remove a caixa e o que estiver nela. Retorna o dono (ou null se não existia). */
  @Synchronized
  fun revoke(boxId: String): String? {
    val b = box(boxId) ?: return null
    kv.remove(BOX + boxId)
    boxDir(boxId).deleteRecursively()
    return b.owner
  }

  /** Remove as caixas de quem não é mais contato aceito. Retorna as removidas. */
  @Synchronized
  fun revokeAllExcept(owners: Set<String>): List<Box> =
    boxes().filter { it.owner !in owners }.onEach { revoke(it.id) }

  @Synchronized
  fun wipe() {
    boxes().forEach { kv.remove(BOX + it.id) }
    dir.deleteRecursively()
  }

  /** Depósito anônimo (qualquer amigo do dono com o token). Idempotente por id. */
  @Synchronized
  fun put(boxId: String, dep: String, id: String, blob: String) {
    val b = box(boxId) ?: throw MailboxRefused(UNKNOWN_BOX)
    if (!sameHash(dep, b.depHash)) throw MailboxRefused(BAD_TOKEN)
    if (!ID.matches(id)) throw MailboxRefused("id inválido")
    if (blob.isEmpty() || blob.length > MAX_BLOB_CHARS) throw MailboxRefused("envelope grande demais")
    val f = itemFile(boxId, id)
    if (f.exists()) return
    val items = boxDir(boxId).listFiles().orEmpty()
    if (items.size >= MAX_ITEMS_PER_BOX || items.sumOf { it.length() } + blob.length > MAX_BYTES_PER_BOX) {
      throw MailboxRefused("caixa cheia")
    }
    if (totalBytes() + blob.length > MAX_TOTAL_BYTES) throw MailboxRefused("mailbox sem espaço")
    f.parentFile?.mkdirs()
    f.writeText(JSONObject().put("id", id).put("at", now()).put("seq", System.nanoTime()).put("blob", blob).toString())
  }

  /** Busca do dono (credencial `fetch`). Respeita um teto de tamanho da resposta. */
  @Synchronized
  fun fetch(boxId: String, key: String, limit: Int): Pair<List<Item>, Boolean> {
    checkOwner(boxId, key)
    val all = boxDir(boxId).listFiles().orEmpty().mapNotNull(::readItem).sortedWith(compareBy({ it.at }, { it.seq }))
    val out = mutableListOf<Item>()
    var chars = 0
    for (it in all) {
      if (out.size >= limit.coerceIn(1, MAX_FETCH) || chars + it.blob.length > MAX_FETCH_CHARS) break
      out += it
      chars += it.blob.length
    }
    return out to (out.size < all.size)
  }

  @Synchronized
  fun ack(boxId: String, key: String, ids: List<String>): Int {
    checkOwner(boxId, key)
    return ids.count { ID.matches(it) && itemFile(boxId, it).delete() }
  }

  /** Apaga envelopes vencidos. Retorna quantos. */
  @Synchronized
  fun cleanup(): Int {
    val limit = now() - TTL_MS
    var n = 0
    for (b in boxes()) {
      for (f in boxDir(b.id).listFiles().orEmpty()) {
        val at = readItem(f)?.at ?: 0
        if (at < limit && f.delete()) n++
      }
    }
    return n
  }

  @Synchronized
  fun stats(): Map<String, Any?> {
    val bs = boxes()
    val files = bs.flatMap { boxDir(it.id).listFiles().orEmpty().toList() }
    return mapOf("boxes" to bs.size, "items" to files.size, "bytes" to files.sumOf { it.length() }.toDouble())
  }

  private fun checkOwner(boxId: String, key: String) {
    val b = box(boxId) ?: throw MailboxRefused(UNKNOWN_BOX)
    if (!sameHash(key, b.fetchHash)) throw MailboxRefused(BAD_TOKEN)
  }

  private fun box(id: String): Box? = if (BOXID.matches(id)) kv.get(BOX + id)?.let(::parseBox) else null

  private fun putBox(b: Box) = kv.put(
    BOX + b.id,
    JSONObject().put("id", b.id).put("owner", b.owner).put("fh", b.fetchHash).put("dh", b.depHash).put("at", b.createdAt).toString(),
  )

  private fun parseBox(s: String): Box? = try {
    val j = JSONObject(s)
    Box(j.getString("id"), j.getString("owner"), j.getString("fh"), j.getString("dh"), j.getLong("at"))
  } catch (e: Exception) {
    null
  }

  private fun readItem(f: File): Item? = try {
    val j = JSONObject(f.readText())
    Item(j.getString("id"), j.getLong("at"), j.getString("blob"), j.optLong("seq"))
  } catch (e: Exception) {
    null
  }

  private fun totalBytes(): Long = dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }

  // O id da caixa é base64url (sem '/'), mas o nome do arquivo do envelope vem do hash do id.
  private fun boxDir(boxId: String) = File(dir, boxId)
  private fun itemFile(boxId: String, id: String) =
    File(boxDir(boxId), Crypto.sha256(id.toByteArray()).joinToString("") { "%02x".format(it) })

  private fun hash(secret: String) = Crypto.b64(Crypto.sha256("onyx-mbx-secret-v1|$secret".toByteArray()))
  private fun sameHash(secret: String, h: String) =
    MessageDigest.isEqual(hash(secret).toByteArray(), h.toByteArray())

  companion object {
    const val MAX_BOXES = 20
    const val MAX_ITEMS_PER_BOX = 300
    const val MAX_BYTES_PER_BOX = 5L * 1024 * 1024
    const val MAX_TOTAL_BYTES = 100L * 1024 * 1024
    const val MAX_BLOB_CHARS = 64 * 1024
    const val MAX_FETCH = 50
    const val MAX_FETCH_CHARS = 800 * 1024
    const val TTL_MS = 14L * 24 * 60 * 60 * 1000
    const val UNKNOWN_BOX = "caixa desconhecida"
    const val BAD_TOKEN = "credencial inválida"
    private const val BOX = "box."
    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val BOXID = Regex("^[A-Za-z0-9_-]{8,64}$")
  }
}

/**
 * Servidor local atrás do `.onion` de mailbox (ADR 0018). SEM handshake de identidade: quem deposita
 * prova só que tem o token (`dep`); quem busca, a credencial (`fetch`).
 *
 *   {"t":"put","rid","box","dep","id","blob"}        → {"t":"r","rid","ok":true}
 *   {"t":"fetch","rid","box","key","limit"}          → {"t":"r","rid","ok":true,"items":[{id,blob}],"more":bool}
 *   {"t":"ack","rid","box","key","ids":[...]}        → {"t":"r","rid","ok":true,"n":N}
 *   erro                                             → {"t":"r","rid","ok":false,"error":"..."}
 */
internal class MailboxHostServer(
  port: Int,
  private val host: MailboxHost,
  private val log: (String) -> Unit,
) : WebSocketServer(InetSocketAddress("127.0.0.1", port)) {

  private val requests = ConcurrentHashMap<ServerConn, Int>()

  init {
    isReuseAddr = true
    connectionLostTimeout = 60
  }

  override fun onStart() = log("mailbox para amigos ouvindo em 127.0.0.1:$port")

  override fun onOpen(conn: ServerConn, handshake: ClientHandshake) {
    requests[conn] = 0
  }

  override fun onClose(conn: ServerConn, code: Int, reason: String?, remote: Boolean) {
    requests.remove(conn)
  }

  override fun onMessage(conn: ServerConn, message: String) {
    val n = requests.merge(conn, 1, Int::plus) ?: 1
    val json = Wire.parse(message)
    if (json == null || n > MAX_REQUESTS_PER_CONN) { conn.close(1008, "limite"); return }
    val resp = JSONObject().put("t", "r").put("rid", json.optString("rid").take(16))
    try {
      when (json.optString("t")) {
        "put" -> host.put(json.getString("box"), json.getString("dep"), json.getString("id"), json.getString("blob"))
        "fetch" -> {
          val (items, more) = host.fetch(json.getString("box"), json.getString("key"), json.optInt("limit", 50))
          val arr = JSONArray()
          items.forEach { arr.put(JSONObject().put("id", it.id).put("blob", it.blob)) }
          resp.put("items", arr).put("more", more)
        }
        "ack" -> {
          val ids = json.getJSONArray("ids")
          val list = (0 until minOf(ids.length(), MailboxHost.MAX_FETCH * 2)).map { ids.getString(it) }
          resp.put("n", host.ack(json.getString("box"), json.getString("key"), list))
        }
        else -> throw MailboxRefused("operação desconhecida")
      }
      resp.put("ok", true)
    } catch (e: MailboxRefused) {
      resp.put("ok", false).put("error", e.message)
    } catch (e: Exception) {
      resp.put("ok", false).put("error", "requisição inválida")
    }
    if (conn.isOpen) conn.send(resp.toString())
  }

  override fun onError(conn: ServerConn?, ex: Exception) {
    log("erro na mailbox local: ${ex.message}")
  }

  companion object {
    const val MAX_REQUESTS_PER_CONN = 200
  }
}
