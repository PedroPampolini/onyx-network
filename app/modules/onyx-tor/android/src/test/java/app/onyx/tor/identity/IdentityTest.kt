package app.onyx.tor.identity

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

private fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
private fun words(file: String): List<String> =
  IdentityTest::class.java.classLoader!!.getResource(file)!!.readText().lines().filter { it.isNotBlank() }

class CryptoTest {
  @Test fun ed25519_rfc8032_vector1() {
    val sk = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    val pk = Crypto.publicKey(sk)
    assertEquals("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", pk.toHex())
    val sig = Crypto.sign(sk, ByteArray(0))
    assertEquals(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
      sig.toHex(),
    )
    assertTrue(Crypto.verify(pk, ByteArray(0), sig))
    assertFalse(Crypto.verify(pk, byteArrayOf(1), sig))
  }

  @Test fun slip10_ed25519_vector1_master() {
    val master = Crypto.slip10MasterKey(hex("000102030405060708090a0b0c0d0e0f"))
    assertEquals("2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7", master.toHex())
    assertEquals("a4b2856bfec510abab89753fac1ac0e1112364e7d250545963f135f2a33188ed", Crypto.publicKey(master).toHex())
  }

  @Test fun base64url_matches_jdk() {
    val enc = java.util.Base64.getUrlEncoder().withoutPadding()
    for (n in 0..70) {
      val data = Crypto.randomBytes(n)
      assertEquals(enc.encodeToString(data), Crypto.b64(data))
      assertArrayEquals(data, Crypto.unb64(Crypto.b64(data)))
    }
  }

  @Test(expected = IllegalArgumentException::class) fun base64url_rejects_garbage() {
    Crypto.unb64("ab+c")
  }
}

class Bip39Test {
  private val en = Bip39(words("bip39-english.txt"))
  private val pt = Bip39(words("bip39-portuguese.txt"))

  @Test fun official_vector_24_words_zero_entropy() {
    val m = en.fromEntropy(ByteArray(32))
    assertEquals(List(23) { "abandon" } + "art", m)
    en.validate(m)
    assertEquals(
      "bda85446c68413707090a52022edd26a1c9462295029f2e60cd7c4f2bbd3097170af7a4d73245cafa9c3cca8d561a7c3de6f5d4a10be8ed2a5e608d68f92fcc8",
      en.toSeed(m, "TREZOR").toHex(),
    )
  }

  @Test fun portuguese_roundtrip_and_checksum() {
    repeat(20) {
      val m = pt.generate()
      assertEquals(24, m.size)
      pt.validate(m)
      pt.validate(Bip39.normalizeInput("  " + m.joinToString("   ").uppercase() + "\n"))
    }
  }

  @Test fun rejects_wrong_checksum_and_unknown_words() {
    val m = pt.generate().toMutableList()
    val swapped = m.toMutableList().also { val t = it[0]; it[0] = it[1]; it[1] = t }
    if (swapped != m) {
      try { pt.validate(swapped); fail("checksum deveria falhar") } catch (e: IllegalArgumentException) { /* ok */ }
    }
    m[5] = "naoexiste"
    try { pt.validate(m); fail("palavra desconhecida") } catch (e: IllegalArgumentException) {
      assertTrue(e.message!!.contains("naoexiste"))
    }
  }

  @Test fun same_words_same_root() {
    val m = pt.generate()
    val a = Crypto.slip10MasterKey(pt.toSeed(m))
    val b = Crypto.slip10MasterKey(pt.toSeed(Bip39.normalizeInput(m.joinToString(" "))))
    assertArrayEquals(a, b)
  }
}

class CardAndHandshakeTest {
  private val onionA = "a".repeat(56)
  private val onionB = "b".repeat(56)

  private fun newIdentity(onion: String, name: String): Pair<IdentityCard, ByteArray> {
    val root = Crypto.randomBytes(32)
    val device = Crypto.randomBytes(32)
    return IdentityCard.issue(root, Crypto.publicKey(device), onion, name, 1_700_000_000_000) to device
  }

  @Test fun card_roundtrip_verifies() {
    val (card, _) = newIdentity(onionA, "Pedro Ç ✓")
    val decoded = IdentityCard.decodeVerified(card.encode())
    assertEquals(card, decoded)
  }

  @Test fun tampered_card_is_rejected() {
    val (card, _) = newIdentity(onionA, "Lia")
    val forged = card.copy(onion = onionB)
    try { IdentityCard.decodeVerified(forged.encode()); fail() } catch (e: IllegalArgumentException) {
      assertTrue(e.message!!.contains("assinatura"))
    }
    val renamed = card.copy(name = "Outra")
    try { IdentityCard.decodeVerified(renamed.encode()); fail() } catch (e: IllegalArgumentException) { /* ok */ }
  }

  @Test fun card_from_another_root_does_not_verify() {
    val (a, _) = newIdentity(onionA, "A")
    val (b, _) = newIdentity(onionA, "B")
    try { IdentityCard.decodeVerified(a.copy(sig = b.sig).encode()); fail() } catch (e: IllegalArgumentException) { /* ok */ }
  }

  @Test fun handshake_signatures_bind_nonces_and_onions() {
    val (cardR, deviceR) = newIdentity(onionB, "R")
    val nI = Crypto.b64(Crypto.randomBytes(32))
    val nR = Crypto.b64(Crypto.randomBytes(32))
    val sig = Crypto.b64(Crypto.sign(deviceR, Handshake.respTranscript(nI, nR, onionB, onionA)))
    assertTrue(Handshake.verifyDeviceSig(cardR, Handshake.respTranscript(nI, nR, onionB, onionA), sig))
    // replay com outro nonce, outro onion ou papel trocado falha
    assertFalse(Handshake.verifyDeviceSig(cardR, Handshake.respTranscript(nR, nI, onionB, onionA), sig))
    assertFalse(Handshake.verifyDeviceSig(cardR, Handshake.respTranscript(nI, nR, onionB, "c".repeat(56)), sig))
    assertFalse(Handshake.verifyDeviceSig(cardR, Handshake.initTranscript(nI, nR, onionB, onionA), sig))
    assertNotEquals(
      Handshake.respTranscript(nI, nR, onionB, onionA).toList(),
      Handshake.initTranscript(nI, nR, onionB, onionA).toList(),
    )
  }
}

// Âncora para getResource
class IdentityTest
