package app.onyx.tor.net

import app.onyx.tor.identity.Crypto
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Rede de supernós: Kotlin ↔ TypeScript (vetores de Onyx-Backend `npm run vectors`, seção "net").
 * Se falhar, o app e o supernó assinam/conferem bytes diferentes.
 */
class NetVectorsTest {
  private val v: JSONObject = JSONObject(File("../../../../protocol/test-vectors/v1.json").readText())
  private val net = v.getJSONObject("net")
  private fun seed(b: Int) = ByteArray(32) { b.toByte() }

  @Test fun canonical_json_matches_typescript() {
    val cases = net.getJSONArray("canon")
    for (i in 0 until cases.length()) {
      val c = cases.getJSONObject(i)
      assertEquals("caso $i", c.getString("canon"), Canon.encode(c.get("input")))
    }
  }

  @Test fun canonical_json_rejects_floats_and_bad_keys() {
    assertThrowsCanon { Canon.encode(JSONObject().put("a", 1.5)) }
    assertThrowsCanon { Canon.encode(JSONObject().put("A", 1)) }
  }

  private fun assertThrowsCanon(f: () -> Unit) {
    try {
      f(); throw AssertionError("deveria falhar")
    } catch (_: Canon.CanonError) {
    }
  }

  @Test fun records_signed_by_kotlin_equal_typescript() {
    val recs = net.getJSONArray("records")
    for (i in 0 until recs.length()) {
      val x = recs.getJSONObject(i)
      val ts = x.getJSONObject("rec")
      // Assinar de novo em Kotlin, com a mesma semente (seed 1) e o mesmo corpo, dá os mesmos bytes e assinatura.
      val mine = NetRecords.sign(seed(1), ts.getString("type"), ts.getLong("ts"), ts.getJSONObject("body"))
      assertEquals(x.getString("signedBytes"), String(NetRecords.signedBytes(mine), Charsets.UTF_8))
      assertEquals(x.getString("sig"), mine.getString("sig"))
      assertEquals(x.getString("canon"), Canon.encode(mine))
      assertEquals(x.getString("hash"), NetRecords.hash(mine))
      // E o registro do TypeScript confere aqui.
      assertTrue(NetRecords.verify(ts))
      assertEquals(x.getString("hash"), NetRecords.hash(ts))
    }
  }

  @Test fun tampered_record_fails() {
    val rec = JSONObject(net.getJSONArray("records").getJSONObject(0).getJSONObject("rec").toString())
    rec.getJSONObject("body").put("text", "outro texto")
    assertFalse(NetRecords.verify(rec))
    val extra = JSONObject(net.getJSONArray("records").getJSONObject(0).getJSONObject("rec").toString()).put("x", 1)
    assertFalse(NetRecords.verify(extra))
  }

  @Test fun dht_keys_match() {
    val d = net.getJSONObject("dhtKey")
    assertEquals(d.getString("hex"), Xor.hex(NetRecords.dhtKey(d.getString("label"))))
    assertEquals(d.getString("backupHex"), Xor.hex(NetRecords.dhtKey(d.getString("backupLabel"))))
  }

  @Test fun node_record_and_challenge() {
    val n = net.getJSONObject("nodeRecord")
    val rec = NodeRec.parse(n.getJSONObject("rec"))
    assertNotNull(rec)
    assertEquals(n.getString("id"), Xor.hex(rec!!.id))
    val ch = n.getJSONObject("challenge")
    val bytes = NodeRec.challengeBytes(ch.getString("nonce"), rec.addr)
    assertEquals(ch.getString("bytes"), String(bytes, Charsets.US_ASCII))
    assertTrue(Crypto.verify(Crypto.unb64(rec.key), bytes, Crypto.unb64(ch.getString("sig"))))
    // Adulterado (outro endereço) → recusado.
    assertNull(NodeRec.parse(JSONObject(n.getJSONObject("rec").toString()).put("addr", "d".repeat(56))))
  }

  @Test fun xor_order_matches() {
    val c = net.getJSONObject("closest")
    val target = NetClient.hexBytes(c.getString("target"))
    val keys = (0 until c.getJSONArray("keys").length()).map { c.getJSONArray("keys").getString(it) }
    val order = keys.sortedWith { a, b -> Xor.cmp(target, Crypto.sha256(Crypto.unb64(a)), Crypto.sha256(Crypto.unb64(b))) }
    assertEquals((0 until 5).map { c.getJSONArray("order").getString(it) }, order)
  }
}
