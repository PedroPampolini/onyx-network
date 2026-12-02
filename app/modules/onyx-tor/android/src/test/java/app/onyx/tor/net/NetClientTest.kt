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
            else -> r.getString("type") + "|" + r.getString("author")
          }
          val cur = n.store[k]
          if (cur == null || NetRecords.version(cur) < NetRecords.version(r)) { n.store[k] = r; res.put(JSONObject().put("stored", true)) }
          else res.put(JSONObject().put("stored", false).put("reason", "já existe uma versão mais recente"))
        }
        JSONObject().put("results", res)
      }
      "rec.get" -> JSONObject().put("rec", n.store[args.getString("type") + "|" + args.getString("author")] ?: JSONObject.NULL)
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

  @Test fun discovered_nodes_are_remembered_between_instances() {
    val kv = MapKv()
    NetClient(transport, kv, {}).also { it.setSeeds(listOf(nodes[0].addr)) }.publish(listOf(backup(1000)))
    // Sem sementes, um cliente novo com o mesmo armazenamento ainda alcança a rede.
    val again = NetClient(transport, kv, {})
    assertTrue(again.knownCount() >= 3)
    assertNotNull(again.latest("backup", author))
  }
}
