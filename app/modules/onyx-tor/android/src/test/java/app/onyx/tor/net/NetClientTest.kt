package app.onyx.tor.net

import app.onyx.tor.e2ee.MapKv
import app.onyx.tor.identity.Crypto
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * NetClient contra uma rede falsa em memória (mesmas regras do supernó: find_node devolve os 8 mais próximos
 * que aquele supernó conhece; rec.putMany guarda; rec.get devolve).
 */
class NetClientTest {
  private class FakeNode(val seed: ByteArray, val addr: String, val name: String) {
    val rec: NodeRec = NodeRec.parse(sign())!!
    val store = HashMap<String, JSONObject>()
    var online = true
    var knows: List<FakeNode> = emptyList()

    private fun sign(): JSONObject {
      val j = JSONObject().put("v", 1).put("key", Crypto.b64(Crypto.publicKey(seed))).put("addr", addr)
        .put("name", name).put("ver", "onyx-net/1").put("ts", 1_700_000_000_000L)
      return j.put("sig", Crypto.b64(Crypto.sign(seed, NodeRec.signedBytes(j))))
    }
  }

  private val nodes = (1..10).map { i ->
    val addr = (0 until 56).map { "abcdefghijklmnopqrstuvwxyz234567"[(i * 7 + it * 3) % 32] }.joinToString("")
    FakeNode(ByteArray(32) { (i * 13 + it).toByte() }, addr, "sn$i")
  }.also { all -> all.forEach { n -> n.knows = all } }
  private val byAddr = nodes.associateBy { it.addr }
  var calls = 0

  private val transport = NetTransport { onion, op, args, _ ->
    calls++
    val n = byAddr[onion] ?: throw IllegalStateException("inexistente")
    if (!n.online) throw IllegalStateException("supernó inalcançável")
    when (op) {
      "net.seeds" -> JSONObject().put("nodes", JSONArray(listOf(n.rec.json) + n.knows.filter { it.online }.take(4).map { it.rec.json }))
      "net.find_node" -> {
        val t = NetClient.hexBytes(args.getString("target"))
        JSONObject().put("nodes", JSONArray(n.knows.sortedWith { a, b -> Xor.cmp(t, a.rec.id, b.rec.id) }.take(8).map { it.rec.json }))
      }
      "rec.putMany" -> {
        val recs = args.getJSONArray("recs")
        val res = JSONArray()
        for (i in 0 until recs.length()) {
          val r = recs.getJSONObject(i)
          // Nome: uma entrada por (nome, autor); imagem: uma por hash.
          val k = when (r.getString("type")) {
            "name" -> "name|" + r.getString("author") + "|" + r.getJSONObject("body").getString("name")
            "blob" -> "blob|" + NetRecords.blobHash(r.getJSONObject("body").getString("data"))
            "entry" -> "entry|" + r.getString("author") + "|" + r.getJSONObject("body").getLong("seq").toString().padStart(10, '0')
            "ref" -> "ref|" + r.getJSONObject("body").getString("to") + "|" + r.getString("author") + ":" + r.getJSONObject("body").getLong("seq")
            else -> r.getString("type") + "|" + r.getString("author")
          }
          val cur = n.store[k]
          if (cur == null || NetRecords.version(cur) < NetRecords.version(r)) { n.store[k] = r; res.put(JSONObject().put("stored", true)) }
          else res.put(JSONObject().put("stored", false).put("reason", "já existe uma versão mais recente"))
        }
        JSONObject().put("results", res)
      }
      "rec.get" -> JSONObject().put("rec", n.store[args.getString("type") + "|" + args.getString("author")] ?: JSONObject.NULL)
      "log.get" -> {
        val a = args.getString("author")
        val from = args.getLong("from")
        JSONObject().put("entries", JSONArray(n.store.filterKeys { it.startsWith("entry|$a|") }.toSortedMap().values
          .filter { it.getJSONObject("body").getLong("seq") >= from }.take(args.getInt("limit"))))
      }
      "refs.list" -> JSONObject().put("refs", JSONArray(n.store.filterKeys { it.startsWith("ref|" + args.getString("to") + "|") }.values
        .filter { it.getJSONObject("body").getBoolean("active") }))
      "name.search" -> JSONObject().put("entries", JSONArray(n.store.values.filter {
        it.getString("type") == "name" && it.getJSONObject("body").getString("name") == args.getString("name") && it.getJSONObject("body").getBoolean("active")
      }))
      "rec.blob" -> JSONObject().put("rec", n.store.values.firstOrNull {
        it.getString("type") == "blob" && NetRecords.blobHash(it.getJSONObject("body").getString("data")) == args.getString("hash")
      } ?: JSONObject.NULL)
      else -> throw NetRemoteError("operação desconhecida")
    }
  }

  private fun client(seeds: List<FakeNode> = listOf(nodes[0])) =
    NetClient(transport, MapKv(), {}).also { it.setSeeds(seeds.map { s -> s.addr }) }

  private val me = ByteArray(32) { 42 }
  private val author = Crypto.b64(Crypto.publicKey(me))
  private fun backup(ts: Long, blob: String = "obk1.AAAA") = NetRecords.sign(me, "backup", ts, JSONObject().put("blob", blob))
  private fun responsible(type: String) = NetRecords.dhtKey(NetRecords.label(type, author)).let { t ->
    nodes.sortedWith { a, b -> Xor.cmp(t, a.rec.id, b.rec.id) }.take(3)
  }

  @Test fun publish_goes_to_the_three_closest_nodes() {
    val p = client().publish(listOf(backup(1000)))
    val exp = responsible("backup")
    assertEquals(exp.map { it.name }.sorted(), p.nodes.sorted())
    assertEquals(3, p.stored)
    assertEquals(exp.toSet(), nodes.filter { it.store.isNotEmpty() }.toSet())
  }

  @Test fun latest_picks_newest_valid_and_reports_stale() {
    val c = client()
    c.publish(listOf(backup(1000, "obk1.VELHO")))
    val resp = responsible("backup")
    // Só dois recebem a versão nova; o terceiro fica atrasado.
    resp.take(2).forEach { it.store["backup|$author"] = backup(2000, "obk1.NOVO") }
    val l = c.latest("backup", author)!!
    assertEquals("obk1.NOVO", l.rec.getJSONObject("body").getString("blob"))
    assertEquals(resp.take(2).map { it.name }.sorted(), l.from.sorted())
    assertEquals(listOf(resp[2].name), l.stale)
  }

  @Test fun forged_record_from_a_node_is_ignored() {
    val c = client()
    c.publish(listOf(backup(1000, "obk1.BOM")))
    val liar = responsible("backup")[0]
    val forged = JSONObject(backup(9999, "obk1.MAU").toString())
    forged.getJSONObject("body").put("blob", "obk1.TROCADO") // assinatura não bate mais
    liar.store["backup|$author"] = forged
    assertEquals("obk1.BOM", c.latest("backup", author)!!.rec.getJSONObject("body").getString("blob"))
  }

  @Test fun offline_node_is_skipped_and_nothing_found_returns_null() {
    val c = client()
    assertNull(c.latest("backup", author))
    responsible("backup")[0].online = false
    val p = c.publish(listOf(backup(1000)))
    assertTrue(p.nodes.size >= 2)
    assertNotNull(c.latest("backup", author))
  }

  @Test fun profile_name_search_and_photo() {
    val (nonce, tag) = Tag.mine(author, "pedro")!!
    val c = client()
    val photo = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("foto".toByteArray())
    val now = 5000L
    c.publish(listOf(
      NetRecords.sign(me, "blob", now, JSONObject().put("mime", "image/webp").put("data", photo)),
      NetRecords.sign(me, "name", now, JSONObject().put("name", "pedro").put("tag", tag).put("nonce", nonce).put("active", true)),
      NetRecords.sign(me, "profile", now, JSONObject().put("name", "pedro").put("display", "Pedro").put("bio", "")
        .put("photo", NetRecords.blobHash(photo)).put("tag", tag).put("nonce", nonce)),
    ))
    // Outra chave tentando usar a mesma tag (prova copiada): não aparece.
    val liar = ByteArray(32) { 7 }
    c.publish(listOf(NetRecords.sign(liar, "name", now, JSONObject().put("name", "pedro").put("tag", tag).put("nonce", nonce).put("active", true))))

    val hits = c.searchName("  Pédro ")
    assertEquals(listOf(author), hits.map { it.author })
    assertEquals(tag, hits[0].tag)
    assertEquals("Pedro", c.profile(author)!!.rec.getJSONObject("body").getString("display"))
    assertEquals(photo, c.blob(NetRecords.blobHash(photo))!!.getString("data"))
  }

  // ------------------------------------------------------------ 5c: log encadeado

  private fun log(n: Int): List<JSONObject> {
    var prev = ""
    return (1..n).map { s ->
      NetRecords.sign(me, "entry", 1000L + s, JSONObject().put("seq", s).put("prev", prev).put("kind", "post").put("text", "post $s"))
        .also { prev = NetRecords.hash(it) }
    }
  }
  private fun headOf(e: JSONObject) =
    NetRecords.sign(me, "head", 9999, JSONObject().put("seq", e.getJSONObject("body").getLong("seq")).put("hash", NetRecords.hash(e)))

  @Test fun read_log_checks_the_chain_and_reads_incrementally() {
    val c = client()
    assertNull(c.head(author))
    val es = log(5)
    c.publish(es + headOf(es.last()))
    val all = c.readLog(author, 1, "")
    assertEquals(5L, all.headSeq)
    assertEquals((1L..5L).toList(), all.entries.map { it.seq })
    assertEquals("post 3", all.entries[2].text)
    // Leitura incremental: só o que veio depois do #3, continuando do hash que o app já tinha.
    val more = c.readLog(author, 4, NetRecords.hash(es[2]))
    assertEquals(listOf(4L, 5L), more.entries.map { it.seq })
    // Se o "passado" que o app tinha não bate, recusa (alguém reescreveu o log).
    try {
      c.readLog(author, 4, NetRecords.hash(es[1])); throw AssertionError("deveria recusar")
    } catch (e: NetClient.LogError) {
      assertTrue(e.message!!.contains("mudou o passado"))
    }
    // Primeira leitura limitada: só as mais recentes.
    assertEquals(listOf(4L, 5L), c.readLog(author, 1, "", max = 2).entries.map { it.seq })
  }

  @Test fun read_log_survives_a_lying_node_and_fails_when_nobody_answers() {
    val c = client()
    val es = log(3)
    c.publish(es + headOf(es.last()))
    // Um responsável troca a entrada #2 por uma forjada (assinatura não bate): os outros cobrem.
    val liar = responsible("entry").first()
    val forged = JSONObject(es[1].toString()).also { it.getJSONObject("body").put("text", "forjado") }
    liar.store["entry|$author|" + "2".padStart(10, '0')] = forged
    assertEquals(listOf("post 1", "post 2", "post 3"), c.readLog(author, 1, "").entries.map { it.text })
    // Rede inteira fora do ar: "não sei" (erro), não "não tem posts".
    // (Com só os 3 responsáveis fora, a busca chega aos próximos mais perto — o comportamento normal do Kademlia.)
    nodes.forEach { it.online = false }
    try {
      c.head(author); throw AssertionError("deveria falhar")
    } catch (_: NetClient.LogError) {
    }
  }

  // ------------------------------------------------------------ 5d: interações

  @Test fun interactions_index_likes_replies_undo_and_forgery() {
    val c = client()
    val post = log(1)[0]
    val to = NetRecords.hash(post)
    fun ref(seed: ByteArray, ts: Long, seq: Long, kind: String, active: Boolean, text: String? = null) =
      NetRecords.sign(seed, "ref", ts, JSONObject().put("to", to).put("to_author", author).put("kind", kind).put("seq", seq)
        .put("hash", NetRecords.hash(post)).put("active", active).also { if (text != null) it.put("text", text) })
    val bob = ByteArray(32) { 9 }
    val carol = ByteArray(32) { 11 }
    c.publish(listOf(ref(bob, 100, 1, "reply", true, "oi!"), ref(bob, 101, 2, "like", true), ref(carol, 102, 1, "like", true)))
    var refs = c.refs(to)
    assertEquals(2, refs.count { it.kind == "like" })
    assertEquals(listOf("oi!"), refs.filter { it.kind == "reply" }.map { it.text })
    // Bob descurte: mesma (autor, seq) com active=false e ts maior.
    c.publish(listOf(ref(bob, 200, 2, "like", false)))
    refs = c.refs(to)
    assertEquals(1, refs.count { it.kind == "like" })
    // Ref forjado (assinatura não bate) não conta.
    val forged = JSONObject(ref(carol, 300, 5, "like", true).toString()).also { it.getJSONObject("body").put("seq", 6) }
    nodes.forEach { it.store["ref|$to|forjado"] = forged }
    assertEquals(1, c.refs(to).count { it.kind == "like" })
  }

  @Test fun discovered_nodes_are_remembered_between_instances() {
    val kv = MapKv()
    NetClient(transport, kv, {}).also { it.setSeeds(listOf(nodes[0].addr)) }.publish(listOf(backup(1000)))
    // Sem sementes, um cliente novo com o mesmo armazenamento ainda alcança a rede.
    val again = NetClient(transport, kv, {})
    assertTrue(again.knownCount() >= 3)
    assertNotNull(again.latest("backup", author))
  }
}
