package app.onyx.tor.net

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** 5a (ADR 0021): tag por Argon2id, nome normalizado, perfil/nome/imagem/cartão — Kotlin ↔ TypeScript. */
class ProfileVectorsTest {
  private val p = JSONObject(File("../../../../protocol/test-vectors/v1.json").readText()).getJSONObject("profile")
  private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

  @Test fun argon2id_tag_v2_matches_typescript() {
    val t = p.getJSONObject("tag")
    val params = t.getJSONObject("params")
    assertEquals(Tag.MEMORY_KIB, params.getInt("memoryKiB"))
    assertEquals(Tag.ITERATIONS, params.getInt("iterations"))
    assertEquals(Tag.DIFFICULTY, params.getInt("difficulty"))
    assertEquals(t.getString("salt"), hex(Tag.SALT))
    val author = t.getString("author")
    val name = t.getString("name")
    val cases = t.getJSONArray("cases")
    for (i in 0 until cases.length()) {
      val c = cases.getJSONObject(i)
      val h = Tag.hash(author, c.getString("name"), c.getString("nonce"))
      assertEquals("${c.getString("name")}/${c.getString("nonce")}", c.getString("hash"), hex(h))
      assertEquals(c.getInt("zeros"), Tag.leadingZeroBits(h))
      assertEquals(c.getString("tag"), Tag.tagOf(h))
    }
    // Minerar em Kotlin (nonces a partir de 0) chega ao MESMO nonce e tag que o supernó.
    val mined = t.getJSONObject("mined")
    val (nonce, tag) = Tag.mine(author, name)!!
    assertEquals(mined.getString("nonce"), nonce)
    assertEquals(mined.getString("tag"), tag)
    assertTrue(Tag.verify(author, name, nonce, tag))
    assertEquals(false, Tag.verify(author, name, nonce, if (tag == "000000") "000001" else "000000"))
    // A prova de um nome não vale para outro (fulano#123123 não vira ciclano#123123 renomeando).
    assertEquals(false, Tag.verify(author, "ciclano", nonce, tag))
  }

  @Test fun name_normalization_matches() {
    val names = p.getJSONArray("names")
    for (i in 0 until names.length()) {
      val n = names.getJSONObject(i)
      assertEquals(n.getString("input"), n.getString("normalized"), Tag.normalizeName(n.getString("input")))
      assertEquals(n.getString("input"), n.getBoolean("valid"), Tag.isValidName(n.getString("normalized")))
    }
  }

  @Test fun profile_name_blob_card_records_match() {
    assertEquals(p.getJSONObject("blob").getString("hash"), NetRecords.blobHash(p.getJSONObject("blob").getString("data")))
    val recs = p.getJSONArray("records")
    val seed = ByteArray(32) { 1 }
    for (i in 0 until recs.length()) {
      val x = recs.getJSONObject(i)
      val ts = x.getJSONObject("rec")
      val mine = NetRecords.sign(seed, ts.getString("type"), ts.getLong("ts"), ts.getJSONObject("body"))
      assertEquals(x.getString("signedBytes"), String(NetRecords.signedBytes(mine), Charsets.UTF_8))
      assertEquals(x.getString("sig"), mine.getString("sig"))
      assertEquals(x.getString("hash"), NetRecords.hash(ts))
      assertTrue(NetRecords.verify(ts))
      assertEquals(x.getString("dhtLabel"), NetRecords.labelOf(ts))
    }
  }
}
