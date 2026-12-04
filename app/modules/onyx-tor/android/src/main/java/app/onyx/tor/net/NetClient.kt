package app.onyx.tor.net

import app.onyx.tor.e2ee.KvStore
import app.onyx.tor.identity.Crypto
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Uma chamada RPC anônima a um supernó. Lança [NetRemoteError] se o supernó recusar. */
fun interface NetTransport {
  fun call(onion: String, op: String, args: JSONObject, timeoutMs: Long): JSONObject
}

class NetRemoteError(msg: String) : Exception(msg)

/**
 * Cliente da rede de supernós (ADR 0020), do lado do app. Sessões ANÔNIMAS: o supernó não sabe quem lê nem
 * quem grava — a autoria vem da assinatura do registro.
 *
 *  - Conhece supernós pelas sementes (app.json) e guarda os que descobre (registros assinados) no KvStore.
 *  - lookup(chave): busca Kademlia iterativa (α = 3 em paralelo) → os K = 3 mais próximos que responderam.
 *  - publish(registros): grava nos K responsáveis de cada chave.
 *  - latest(tipo, autor): pede aos K e fica com a versão mais nova VÁLIDA (assinatura e autor conferidos).
 */
class NetClient(
  private val transport: NetTransport,
  private val kv: KvStore,
  private val log: (String) -> Unit,
  private val k: Int = 3,
  private val alpha: Int = 3,
  private val timeoutMs: Long = 60_000,
) {
  @Volatile private var seeds: List<String> = emptyList()
  private val known = ConcurrentHashMap<String, NodeRec>()
  private val fails = ConcurrentHashMap<String, Int>()
  private val pool = Executors.newFixedThreadPool(alpha.coerceAtLeast(3)) { r -> Thread(r, "onyx-net").apply { isDaemon = true } }

  data class Published(val nodes: List<String>, val stored: Int, val failed: List<String>)
  data class Latest(val rec: JSONObject, val from: List<String>, val stale: List<String>)

  init {
    for (name in kv.keys(NODE)) {
      val rec = kv.get(name)?.let { runCatching { NodeRec.parse(JSONObject(it)) }.getOrNull() }
      if (rec != null) known[rec.key] = rec else kv.remove(name)
    }
  }

  fun setSeeds(list: List<String>) {
    seeds = list.map { it.trim().removeSuffix(".onion") }.filter { Regex("^[a-z2-7]{56}$").matches(it) }.distinct()
  }

  fun knownCount() = known.size

  /** Há por onde entrar na rede (sementes do app.json ou supernós já conhecidos)? */
  fun hasSeeds() = seeds.isNotEmpty() || known.isNotEmpty()

  private fun remember(rec: NodeRec) {
    val cur = known[rec.key]
    if (cur != null && cur.ts >= rec.ts) return
    known[rec.key] = rec
    kv.put(NODE + rec.key, rec.json.toString())
    fails.remove(rec.key)
  }

  private fun failed(rec: NodeRec) {
    val n = (fails[rec.key] ?: 0) + 1
    fails[rec.key] = n
    // Três falhas seguidas: esquece (volta a aparecer se algum supernó o indicar de novo).
    if (n >= 3 && known.size > k) {
      known.remove(rec.key)
      kv.remove(NODE + rec.key)
      fails.remove(rec.key)
    }
  }

  private fun call(addr: String, op: String, args: JSONObject): JSONObject = transport.call(addr, op, args, timeoutMs)

  /** Garante alguns supernós conhecidos, perguntando às sementes. */
  fun bootstrap() {
    if (known.size >= k) return
    for (seed in seeds.shuffled()) {
      try {
        val r = call(seed, "net.seeds", JSONObject().put("n", 16))
        val nodes = r.optJSONArray("nodes") ?: JSONArray()
        for (i in 0 until nodes.length()) NodeRec.parse(nodes.optJSONObject(i))?.let(::remember)
        if (known.size >= k) return
      } catch (e: Exception) {
        log("rede: semente ${seed.take(8)}… não respondeu (${e.message})")
      }
    }
    if (known.isEmpty()) throw IllegalStateException("nenhum supernó alcançável (sementes: ${seeds.size})")
  }

  private fun sorted(target: ByteArray, xs: Collection<NodeRec>) = xs.sortedWith { a, b -> Xor.cmp(target, a.id, b.id) }

  /** Busca Kademlia iterativa: os K supernós mais próximos de `target` que responderam. */
  fun lookup(target: ByteArray): List<NodeRec> {
    bootstrap()
    val cand = LinkedHashMap<String, NodeRec>()
    sorted(target, known.values).take(8).forEach { cand[it.key] = it }
    val asked = HashSet<String>()
    val answered = HashSet<String>()
    repeat(8) {
      val batch = sorted(target, cand.values).filter { it.key !in asked }.take(alpha)
      if (batch.isEmpty()) return@repeat
      batch.forEach { asked += it.key }
      val results = batch.map { n ->
        n to pool.submit(Callable { call(n.addr, "net.find_node", JSONObject().put("target", Xor.hex(target))) })
      }
      for ((n, f) in results) {
        try {
          val nodes = f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS).optJSONArray("nodes") ?: JSONArray()
          answered += n.key
          fails.remove(n.key)
          for (i in 0 until minOf(nodes.length(), 20)) {
            val r = NodeRec.parse(nodes.optJSONObject(i)) ?: continue
            remember(r)
            cand.putIfAbsent(r.key, r)
          }
        } catch (_: Exception) {
          failed(n)
        }
      }
      if (sorted(target, cand.values).take(k).all { it.key in asked }) return sorted(target, cand.values.filter { it.key in answered }).take(k)
    }
    return sorted(target, cand.values.filter { it.key in answered }).take(k)
  }

  /** Grava os registros nos K responsáveis de cada chave. */
  fun publish(recs: List<JSONObject>): Published {
    val groups = recs.groupBy { Xor.hex(NetRecords.dhtKey(NetRecords.labelOf(it))) }
    val ok = LinkedHashSet<String>()
    val bad = LinkedHashSet<String>()
    var stored = 0
    for ((hex, list) in groups) {
      val targets = lookup(hexBytes(hex))
      val futures = targets.map { n ->
        n to pool.submit(Callable { call(n.addr, "rec.putMany", JSONObject().put("recs", JSONArray(list))) })
      }
      for ((n, f) in futures) {
        try {
          val res = f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS).optJSONArray("results") ?: JSONArray()
          for (i in 0 until res.length()) {
            val r = res.optJSONObject(i) ?: continue
            // "já guardado" também conta: o registro está lá.
            if (r.optBoolean("stored") || r.optString("reason") == "já guardado") stored++
          }
          ok += n.name
        } catch (e: Exception) {
          bad += n.name
          log("rede: falhou gravar em ${n.name} (${e.message})")
        }
      }
    }
    return Published(ok.toList(), stored, bad.toList())
  }

  /**
   * A versão mais nova (e válida) de um registro de tipo único (head, backup, profile, card…) do autor.
   * `accept` = conferências extras do tipo (ex.: prova da tag do perfil, cartão do próprio autor).
   */
  fun latest(type: String, author: String, accept: (JSONObject) -> Boolean = { true }): Latest? {
    val targets = lookup(NetRecords.dhtKey(NetRecords.label(type, author)))
    val got = targets.map { n ->
      n to pool.submit(Callable { call(n.addr, "rec.get", JSONObject().put("type", type).put("author", author)) })
    }.mapNotNull { (n, f) ->
      try {
        val rec = f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS).optJSONObject("rec") ?: return@mapNotNull null
        if (!NetRecords.verify(rec) || rec.getString("type") != type || rec.getString("author") != author || !accept(rec)) {
          log("rede: ${n.name} devolveu registro inválido — ignorado")
          null
        } else n to rec
      } catch (_: Exception) {
        null
      }
    }
    if (got.isEmpty()) return null
    val best = got.maxByOrNull { NetRecords.version(it.second) }!!.second
    val v = NetRecords.version(best)
    return Latest(
      best,
      got.filter { NetRecords.version(it.second) == v }.map { it.first.name },
      got.filter { NetRecords.version(it.second) < v }.map { it.first.name },
    )
  }

  // ------------------------------------------------------------ 5a: nomes, perfis, cartões, imagens

  data class NameHit(val name: String, val tag: String, val author: String, val ts: Long)

  private fun tagOk(rec: JSONObject): Boolean {
    val b = rec.optJSONObject("body") ?: return false
    return Tag.verify(rec.getString("author"), b.optString("name"), b.optString("nonce"), b.optString("tag"))
  }

  /**
   * Busca por nome (exato, normalizado): pergunta aos K responsáveis por "name:<nome>", junta por autor (vale a
   * entrada mais nova) e só mostra quem tem a PROVA DA TAG válida — senão qualquer um copiaria a tag de outro.
   */
  fun searchName(input: String, max: Int = 30): List<NameHit> {
    val name = Tag.normalizeName(input)
    require(Tag.isValidName(name)) { "nome inválido" }
    val targets = lookup(NetRecords.dhtKey("name:$name"))
    val best = HashMap<String, JSONObject>()
    targets.map { n -> pool.submit(Callable { call(n.addr, "name.search", JSONObject().put("name", name)) }) }.forEach { f ->
      val list = try { f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS).optJSONArray("entries") ?: JSONArray() } catch (_: Exception) { JSONArray() }
      for (i in 0 until list.length()) {
        val r = list.optJSONObject(i) ?: continue
        if (!NetRecords.verify(r) || r.optString("type") != "name" || r.getJSONObject("body").optString("name") != name) continue
        val cur = best[r.getString("author")]
        if (cur == null || cur.getLong("ts") < r.getLong("ts")) best[r.getString("author")] = r
      }
    }
    val active = best.values.filter { it.getJSONObject("body").optBoolean("active") }.sortedByDescending { it.getLong("ts") }.take(max)
    // A prova custa um Argon2id por autor novo: em paralelo.
    val checked = active.map { r -> r to pool.submit(Callable { tagOk(r) }) }
    return checked.mapNotNull { (r, f) ->
      if (runCatching { f.get(120, TimeUnit.SECONDS) }.getOrDefault(false)) {
        val b = r.getJSONObject("body")
        NameHit(name, b.getString("tag"), r.getString("author"), r.getLong("ts"))
      } else null
    }
  }

  fun profile(author: String): Latest? = latest("profile", author) { tagOk(it) }

  /** Cartão do autor (para "Conversar"): conferido pela raiz dele. */
  fun card(author: String): Latest? = latest("card", author) { r ->
    runCatching { app.onyx.tor.identity.IdentityCard.decodeVerified(r.getJSONObject("body").getString("card")).root == author }.getOrDefault(false)
  }

  /** Imagem pelo hash dos bytes; o primeiro responsável com uma cópia íntegra serve. */
  fun blob(hash: String): JSONObject? {
    for (n in lookup(NetRecords.dhtKey("blob:$hash"))) {
      try {
        val r = call(n.addr, "rec.blob", JSONObject().put("hash", hash)).optJSONObject("rec") ?: continue
        val b = r.optJSONObject("body") ?: continue
        if (NetRecords.verify(r) && r.optString("type") == "blob" && NetRecords.blobHash(b.optString("data")) == hash) return b
      } catch (_: Exception) {
      }
    }
    return null
  }

  // ------------------------------------------------------------ 5c: log do autor (posts)

  /** Uma entrada lida e conferida. `deleted` = o autor apagou (só sobra a marca: número, hash e elo). */
  data class LogEntry(
    val seq: Long,
    val hash: String,
    val prev: String,
    val kind: String,
    val text: String?,
    val target: String?,
    val ts: Long,
    val deleted: Boolean,
    val rec: JSONObject?,
  )

  data class LogRead(val headSeq: Long, val headHash: String, val entries: List<LogEntry>, val stale: List<String>, val from: List<String>)

  class LogError(msg: String) : Exception(msg)

  /**
   * Cabeça (head) mais nova e válida do autor entre os K responsáveis. null = nenhum responsável tem cabeça
   * (o autor nunca postou). Lança [LogError] se NENHUM respondeu — "não sei" é diferente de "não tem".
   */
  fun head(author: String): Latest? {
    val targets = lookup(NetRecords.dhtKey(NetRecords.label("head", author)))
    var answered = 0
    val got = targets.map { n ->
      n to pool.submit(Callable { call(n.addr, "rec.get", JSONObject().put("type", "head").put("author", author)) })
    }.mapNotNull { (n, f) ->
      try {
        val res = f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS)
        answered++
        val rec = res.optJSONObject("rec") ?: return@mapNotNull null
        if (NetRecords.verify(rec) && rec.getString("type") == "head" && rec.getString("author") == author) n to rec else null
      } catch (_: Exception) {
        null
      }
    }
    if (answered == 0) throw LogError("nenhum supernó responsável respondeu")
    if (got.isEmpty()) return null
    val best = got.maxByOrNull { NetRecords.version(it.second) }!!.second
    val v = NetRecords.version(best)
    return Latest(best, got.filter { NetRecords.version(it.second) == v }.map { it.first.name }, got.filter { NetRecords.version(it.second) < v }.map { it.first.name })
  }

  /**
   * Lê o log do autor a partir de `fromSeq` (inclusive) até a cabeça mais nova, conferindo a corrente de trás para
   * frente: hash(#N) = hash da cabeça; prev(#N) = hash(#N-1); … Se `knownHash` vier (o hash de #fromSeq-1 que o app
   * já tinha), a primeira entrada nova precisa apontar para ele — assim ninguém troca o passado sem ser percebido.
   * No máximo `max` entradas (as mais recentes): na primeira leitura de um autor, o app não baixa o log inteiro.
   */
  fun readLog(author: String, fromSeq: Long, knownHash: String, max: Int = 50): LogRead {
    val h = head(author) ?: return LogRead(0, "", emptyList(), emptyList(), emptyList())
    val headSeq = h.rec.getJSONObject("body").getLong("seq")
    val headHash = h.rec.getJSONObject("body").getString("hash")
    if (headSeq < fromSeq) return LogRead(headSeq, headHash, emptyList(), h.stale, h.from)
    val start = maxOf(fromSeq, headSeq - max + 1, 1)
    val targets = lookup(NetRecords.dhtKey(NetRecords.label("entry", author)))
    // Quem tem a cabeça mais nova primeiro (os atrasados podem não ter as entradas novas).
    val ordered = targets.sortedBy { if (it.name in h.from) 0 else 1 }
    val got = HashMap<Long, LogEntry>()
    for (n in ordered) {
      if ((start..headSeq).all { it in got }) break
      var from = start
      while (from <= headSeq) {
        val res = try {
          call(n.addr, "log.get", JSONObject().put("author", author).put("from", from).put("limit", 200))
        } catch (_: Exception) {
          null
        } ?: break
        val list = res.optJSONArray("entries") ?: JSONArray()
        if (list.length() == 0) break
        for (i in 0 until list.length()) {
          val x = list.optJSONObject(i) ?: continue
          val e = if (x.optBoolean("deleted")) {
            LogEntry(x.optLong("seq"), x.optString("hash"), x.optString("prev"), "deleted", null, null, 0, true, null)
          } else {
            if (!NetRecords.verify(x) || x.optString("type") != "entry" || x.optString("author") != author) continue
            val b = x.getJSONObject("body")
            // target: o que a entrada aponta — a entrada apagada (delete) ou o post da interação (reply/like: "to").
            val target = when {
              b.has("target") -> b.optString("target")
              b.has("to") -> b.optString("to")
              else -> null
            }
            LogEntry(b.getLong("seq"), NetRecords.hash(x), b.optString("prev"), b.optString("kind"), b.optString("text").takeIf { b.has("text") },
              target, x.getLong("ts"), false, x)
          }
          if (e.seq in start..headSeq && e.seq !in got) got[e.seq] = e
        }
        from += 200
      }
    }
    // Corrente: da cabeça para trás.
    var expect = headHash
    val out = ArrayList<LogEntry>()
    for (s in headSeq downTo start) {
      val e = got[s] ?: throw LogError("falta a entrada #$s em todos os responsáveis")
      if (e.hash != expect) throw LogError("corrente quebrada na entrada #$s")
      out += e
      expect = e.prev
    }
    if (start == 1L && expect != "") throw LogError("a entrada #1 deveria não ter anterior")
    if (start == fromSeq && fromSeq > 1 && knownHash.isNotEmpty() && expect != knownHash) {
      throw LogError("o log do autor mudou o passado (a entrada #$fromSeq não continua do que este aparelho já tinha)")
    }
    return LogRead(headSeq, headHash, out.reversed(), h.stale, h.from)
  }

  // ------------------------------------------------------------ 5d: interações (respostas e curtidas)

  data class Ref(val author: String, val kind: String, val seq: Long, val hash: String, val text: String?, val ts: Long)

  /**
   * Interações de um post: pergunta aos K responsáveis por "refs:<hash do post>", confere assinatura de cada uma
   * (assinada por quem interagiu), junta por (autor, seq) ficando com a mais nova, e devolve só as ativas.
   * Contagens são aproximadas: cada supernó só sabe o que recebeu.
   */
  fun refs(to: String): List<Ref> {
    val targets = lookup(NetRecords.dhtKey("refs:$to"))
    val best = HashMap<String, JSONObject>()
    targets.map { n -> pool.submit(Callable { call(n.addr, "refs.list", JSONObject().put("to", to)) }) }.forEach { f ->
      val list = try { f.get(timeoutMs + 5_000, TimeUnit.MILLISECONDS).optJSONArray("refs") ?: JSONArray() } catch (_: Exception) { JSONArray() }
      for (i in 0 until list.length()) {
        val r = list.optJSONObject(i) ?: continue
        if (!NetRecords.verify(r) || r.optString("type") != "ref" || r.getJSONObject("body").optString("to") != to) continue
        val k = r.getString("author") + ":" + r.getJSONObject("body").optLong("seq")
        val cur = best[k]
        if (cur == null || cur.getLong("ts") < r.getLong("ts")) best[k] = r
      }
    }
    return best.values.filter { it.getJSONObject("body").optBoolean("active") }.map {
      val b = it.getJSONObject("body")
      Ref(it.getString("author"), b.getString("kind"), b.getLong("seq"), b.getString("hash"), b.optString("text").takeIf { _ -> b.has("text") }, it.getLong("ts"))
    }.sortedBy { it.ts }
  }

  fun wipe() {
    known.clear()
    kv.keys(NODE).forEach(kv::remove)
  }

  companion object {
    private const val NODE = "net.node."
    fun hexBytes(h: String) = ByteArray(h.length / 2) { h.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }
}

/** Transporte real: WebSocket pelo SOCKS do Tor do app, sessão anônima, uma conexão por supernó (reaproveitada). */
class TorNetTransport(socksPort: Int) : NetTransport {
  private val http = okhttp3.OkHttpClient.Builder()
    .proxy(java.net.Proxy(java.net.Proxy.Type.SOCKS, java.net.InetSocketAddress("127.0.0.1", socksPort)))
    .connectTimeout(45, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .build()
  private val conns = ConcurrentHashMap<String, Conn>()

  private inner class Conn(val onion: String) {
    private val pending = ConcurrentHashMap<String, java.util.concurrent.CompletableFuture<JSONObject>>()
    private val opened = java.util.concurrent.CompletableFuture<Unit>()
    @Volatile var dead = false
    private var n = 0
    val ws: okhttp3.WebSocket = http.newWebSocket(okhttp3.Request.Builder().url("ws://$onion.onion/").build(), object : okhttp3.WebSocketListener() {
      override fun onOpen(webSocket: okhttp3.WebSocket, response: okhttp3.Response) {
        webSocket.send("""{"t":"anon"}""")
        opened.complete(Unit)
      }
      override fun onMessage(webSocket: okhttp3.WebSocket, text: String) {
        val f = runCatching { JSONObject(text) }.getOrNull() ?: return
        if (f.optString("t") != "rpc-r") return
        pending.remove(f.optString("rid"))?.complete(f)
      }
      override fun onClosed(webSocket: okhttp3.WebSocket, code: Int, reason: String) = die("conexão encerrada")
      override fun onFailure(webSocket: okhttp3.WebSocket, t: Throwable, response: okhttp3.Response?) = die(t.message ?: "falha")
    })

    private fun die(why: String) {
      dead = true
      conns.remove(onion, this)
      opened.completeExceptionally(IllegalStateException(why))
      pending.values.forEach { it.completeExceptionally(IllegalStateException(why)) }
      pending.clear()
    }

    fun call(op: String, args: JSONObject, timeoutMs: Long): JSONObject {
      try {
        opened.get(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (e: Exception) {
        ws.cancel()
        die("supernó inalcançável")
        throw IllegalStateException("supernó inalcançável: ${(e.cause ?: e).message}")
      }
      val rid = synchronized(this) { (++n).toString() }
      val f = java.util.concurrent.CompletableFuture<JSONObject>()
      pending[rid] = f
      ws.send(JSONObject().put("t", "rpc").put("rid", rid).put("op", op).put("args", args).toString())
      val r = try {
        f.get(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (e: java.util.concurrent.TimeoutException) {
        // Pelo Tor, tempo esgotado costuma ser circuito morto: derruba para a próxima chamada abrir outro.
        ws.cancel()
        die("tempo esgotado")
        throw IllegalStateException("supernó não respondeu")
      } catch (e: java.util.concurrent.ExecutionException) {
        throw IllegalStateException(e.cause?.message ?: "falha")
      }
      if (!r.optBoolean("ok")) throw NetRemoteError(r.optString("error", "recusado"))
      return r.optJSONObject("result") ?: JSONObject()
    }
  }

  override fun call(onion: String, op: String, args: JSONObject, timeoutMs: Long): JSONObject {
    val c = conns.compute(onion) { _, cur -> if (cur == null || cur.dead) Conn(onion) else cur }!!
    return c.call(op, args, timeoutMs)
  }

  fun close() {
    conns.values.forEach { it.ws.close(1000, "fim") }
    conns.clear()
  }
}
