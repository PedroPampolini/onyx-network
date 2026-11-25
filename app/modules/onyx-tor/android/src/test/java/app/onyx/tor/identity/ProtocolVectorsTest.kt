package app.onyx.tor.identity

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Interoperabilidade Kotlin (app) ↔ TypeScript (supernó).
 * Os vetores são gerados por Onyx-Backend (`npm run vectors`) em protocol/test-vectors/v1.json.
 * Se este teste falhar, as duas implementações do protocolo divergiram.
 */
class ProtocolVectorsTest {
  private val v: JSONObject = run {
    // O Gradle roda os testes a partir de app/modules/onyx-tor/android.
    val f = File("../../../../protocol/test-vectors/v1.json")
    require(f.exists()) { "vetores não encontrados em ${f.absolutePath}" }
    JSONObject(f.readText())
  }

  private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

  @Test fun card_bytes_and_signature_match() {
    val seeds = v.getJSONObject("seeds")
    val c = v.getJSONObject("card")
    val card = IdentityCard.issue(hex(seeds.getString("root")), Crypto.publicKey(hex(seeds.getString("device"))), c.getString("onion"), c.getString("name"), c.getLong("ts"))
    assertEquals(c.getString("root"), card.root)
    assertEquals(c.getString("device"), card.device)
    assertEquals(c.getString("signedBytes"), String(IdentityCard.signedBytes(card.root, card.device, card.onion, card.name, card.issuedAt), Charsets.UTF_8))
    assertEquals(c.getString("sig"), card.sig)
    // Cartões codificados pelo TypeScript são aceitos pelo Kotlin.
    assertEquals(card, IdentityCard.decodeVerified(c.getString("encoded")))
    val withUc = IdentityCard.decodeVerified(c.getString("encodedWithUc"))
    assertEquals(v.getJSONObject("usernameCert").getString("encoded"), withUc.uc)
  }

  @Test fun handshake_transcripts_and_signature_match() {
    val h = v.getJSONObject("handshake")
    val resp = Handshake.respTranscript(h.getString("nonceI"), h.getString("nonceR"), h.getString("onionR"), h.getString("onionI"))
    val init = Handshake.initTranscript(h.getString("nonceI"), h.getString("nonceR"), h.getString("onionR"), h.getString("onionI"))
    assertEquals(h.getString("resp"), String(resp, Charsets.US_ASCII))
    assertEquals(h.getString("init"), String(init, Charsets.US_ASCII))
    val device = hex(v.getJSONObject("seeds").getString("device"))
    assertEquals(h.getString("respSigByDevice"), Crypto.b64(Crypto.sign(device, resp)))
  }

  @Test fun username_certificate_verifies_and_binds_to_card() {
    val u = v.getJSONObject("usernameCert")
    val key = u.getString("registryKey")
    val cert = UsernameCert.decodeVerified(u.getString("encoded"), key)
    assertEquals(u.getString("u"), cert.u)
    assertEquals(u.getString("signedBytes"), String(UsernameCert.signedBytes(cert.u, cert.root, cert.ts, cert.idx), Charsets.US_ASCII))
    val card = IdentityCard.decodeVerified(v.getJSONObject("card").getString("encodedWithUc"))
    assertEquals("pedro_99", IdentityCard.verifiedUsername(card, key))
    // Sem a chave do cartório (não configurado) ou com outra chave: sem username.
    assertNull(IdentityCard.verifiedUsername(card, null))
    assertNull(IdentityCard.verifiedUsername(card, v.getJSONObject("card").getString("root")))
  }

  @Test fun merkle_consistency_proofs_match_typescript() {
    val list = v.getJSONObject("merkle").getJSONArray("consistency")
    assertTrue(list.length() > 10)
    for (i in 0 until list.length()) {
      val c = list.getJSONObject(i)
      val proof = (0 until c.getJSONArray("proof").length()).map { Crypto.unb64(c.getJSONArray("proof").getString(it)) }
      val first = c.getLong("first")
      val second = c.getLong("second")
      val r1 = Crypto.unb64(c.getString("firstRoot"))
      val r2 = Crypto.unb64(c.getString("secondRoot"))
      assertTrue("($first, $second)", TransparencyLog.verifyConsistency(first, second, r1, r2, proof))
      if (first in 1 until second) {
        assertFalse("falso positivo ($first, $second)", TransparencyLog.verifyConsistency(first, second, r2, r2, proof))
      }
    }
  }

  @Test fun merkle_proof_and_tree_head_verify() {
    val m = v.getJSONObject("merkle")
    val s = v.getJSONObject("sth")
    val key = v.getJSONObject("usernameCert").getString("registryKey")
    val leaves = (0 until m.getJSONArray("leavesSignedBytes").length()).map {
      TransparencyLog.leafHash(m.getJSONArray("leavesSignedBytes").getString(it).toByteArray(Charsets.US_ASCII))
    }
    val idx = m.getInt("proofIndex")
    val proof = (0 until m.getJSONArray("proof").length()).map { Crypto.unb64(m.getJSONArray("proof").getString(it)) }
    val root = Crypto.unb64(m.getString("root"))
    assertTrue(TransparencyLog.verifyInclusion(leaves[idx], idx.toLong(), leaves.size.toLong(), proof, root))
    assertFalse(TransparencyLog.verifyInclusion(leaves[idx + 1], idx.toLong(), leaves.size.toLong(), proof, root))
    assertEquals(s.getString("signedBytes"), String(TransparencyLog.sthSignedBytes(s.getLong("size"), s.getString("root"), s.getLong("ts")), Charsets.US_ASCII))
    assertTrue(Crypto.verify(Crypto.unb64(key), TransparencyLog.sthSignedBytes(s.getLong("size"), s.getString("root"), s.getLong("ts")), Crypto.unb64(s.getString("sig"))))
  }
}
