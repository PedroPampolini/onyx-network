package app.onyx.tor

import app.onyx.tor.identity.Crypto
import app.onyx.tor.identity.RootDerived
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RootDerivedTest {
  private val root = ByteArray(32) { it.toByte() }

  // Vetor gerado de forma independente (Python: hmac/hashlib + cryptography Ed25519).
  @Test fun onion_is_deterministic_and_matches_reference() {
    val o = RootDerived.onion(root, 0)
    assertEquals("cfsl4tt2wrysldwm7ecyijajuqdj6orjyihk6bgnvjjtqxqmctx7ptid", o.address)
    assertEquals(
      "ED25519-V3:4IAf15kbRTH5n2RXjvMok4dCSdfys3uj/AcuxGqUnXpasz6mExdd8fn2Xt9ZzwaqHK/3VmjvySlmHmT3/4i8IA==",
      o.keyBlob,
    )
    assertEquals(o, RootDerived.onion(root.copyOf(), 0))
    assertNotEquals(o.address, RootDerived.onion(root, 1).address)
  }

  @Test fun onion_checksum_matches_real_address() {
    // Endereço público conhecido: a checagem/base32 tem que reproduzi-lo a partir da chave pública.
    val addr = "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad"
    val pub = base32Decode(addr).copyOfRange(0, 32)
    assertEquals(addr, RootDerived.onionAddress(pub))
  }

  @Test fun backup_roundtrip_and_isolation() {
    val blob = RootDerived.sealBackup(root, """{"contacts":[]}""")
    assertEquals("""{"contacts":[]}""", RootDerived.openBackup(root, blob))
    assertNull(RootDerived.openBackup(Crypto.randomBytes(32), blob))
    assertNull(RootDerived.openBackup(root, blob.dropLast(2) + "AA"))
  }

  private fun base32Decode(s: String): ByteArray {
    val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
    val out = java.io.ByteArrayOutputStream()
    var acc = 0
    var bits = 0
    for (c in s) {
      acc = (acc shl 5) or alphabet.indexOf(c)
      bits += 5
      if (bits >= 8) { bits -= 8; out.write((acc shr bits) and 0xff) }
    }
    return out.toByteArray()
  }
}
