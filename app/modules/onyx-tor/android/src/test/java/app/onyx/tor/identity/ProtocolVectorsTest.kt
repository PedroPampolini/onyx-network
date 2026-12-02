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
}
