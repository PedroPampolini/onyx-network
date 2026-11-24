package app.onyx.tor.e2ee

import app.onyx.tor.identity.Crypto
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.signal.libsignal.protocol.DuplicateMessageException
import org.signal.libsignal.protocol.message.CiphertextMessage

class E2eeTest {
  private val aliceRoot = Crypto.b64(Crypto.randomBytes(32))
  private val bobRoot = Crypto.b64(Crypto.randomBytes(32))

  private fun bytes(s: String) = s.toByteArray(Charsets.UTF_8)
  private fun text(b: ByteArray) = String(b, Charsets.UTF_8)

  /** Alice inicia com o bundle de Bob (como no frame "bundle"). */
  private fun pair(aliceKv: KvStore = MapKv(), bobKv: KvStore = MapKv()): Pair<E2ee, E2ee> {
    val alice = E2ee(SignalStore(aliceKv))
    val bob = E2ee(SignalStore(bobKv))
    // Bundle passa por JSON, como na rede.
    alice.processBundle(bobRoot, JSONObject(bob.bundle().toString()))
    return alice to bob
  }

  @Test fun first_message_is_prekey_then_whisper_both_ways() {
    val (alice, bob) = pair()
    assertTrue(alice.hasSession(bobRoot))
    assertFalse(bob.hasSession(aliceRoot))

    val (t1, c1) = alice.encrypt(bobRoot, bytes("oi bob"))
    assertEquals(CiphertextMessage.PREKEY_TYPE, t1)
    assertEquals("oi bob", text(bob.decrypt(aliceRoot, t1, c1)))
    assertTrue(bob.hasSession(aliceRoot))

    val (t2, c2) = bob.encrypt(aliceRoot, bytes("oi alice ✓"))
    assertEquals(CiphertextMessage.WHISPER_TYPE, t2)
    assertEquals("oi alice ✓", text(alice.decrypt(bobRoot, t2, c2)))

    val (t3, c3) = alice.encrypt(bobRoot, bytes("tudo certo"))
    assertEquals(CiphertextMessage.WHISPER_TYPE, t3)
    assertEquals("tudo certo", text(bob.decrypt(aliceRoot, t3, c3)))
  }

  @Test fun out_of_order_delivery_works() {
    val (alice, bob) = pair()
    val m = (1..5).map { alice.encrypt(bobRoot, bytes("msg $it")) }
    // A primeira (PreKey) precisa chegar para criar a sessão; as demais fora de ordem.
    assertEquals("msg 1", text(bob.decrypt(aliceRoot, m[0].first, m[0].second)))
    for (i in listOf(4, 2, 3, 1)) {
      assertEquals("msg ${i + 1}", text(bob.decrypt(aliceRoot, m[i].first, m[i].second)))
    }
  }

  @Test fun duplicate_message_is_rejected() {
    val (alice, bob) = pair()
    val (t, c) = alice.encrypt(bobRoot, bytes("uma vez"))
    bob.decrypt(aliceRoot, t, c)
    try {
      bob.decrypt(aliceRoot, t, c)
      fail("duplicata deveria falhar")
    } catch (e: DuplicateMessageException) { /* ok */ }
  }

  @Test fun tampered_ciphertext_fails() {
    val (alice, bob) = pair()
    alice.encrypt(bobRoot, bytes("x")).let { (t, c) -> bob.decrypt(aliceRoot, t, c) }
    val (t, c) = bob.encrypt(aliceRoot, bytes("segredo"))
    val raw = Crypto.unb64(c)
    raw[raw.size / 2] = (raw[raw.size / 2].toInt() xor 1).toByte()
    try {
      alice.decrypt(bobRoot, t, Crypto.b64(raw))
      fail("adulteração deveria falhar")
    } catch (e: Exception) { /* ok */ }
  }

  @Test fun state_survives_restart() {
    val aliceKv = MapKv()
    val bobKv = MapKv()
    val (alice, bob) = pair(aliceKv, bobKv)
    alice.encrypt(bobRoot, bytes("antes")).let { (t, c) -> bob.decrypt(aliceRoot, t, c) }

    // "Reinicia" os dois aparelhos: novos objetos sobre o mesmo armazenamento.
    val alice2 = E2ee(SignalStore(aliceKv))
    val bob2 = E2ee(SignalStore(bobKv))
    val (t, c) = bob2.encrypt(aliceRoot, bytes("depois do reinício"))
    assertEquals("depois do reinício", text(alice2.decrypt(bobRoot, t, c)))
  }

  @Test fun prekey_is_consumed_and_replenished() {
    val bobKv = MapKv()
    val bobStore = SignalStore(bobKv)
    val bob = E2ee(bobStore)
    val before = bobStore.preKeyIds().toSet()
    val alice = E2ee(SignalStore(MapKv()))
    val bundle = bob.bundle()
    val used = bundle.getInt("pkId")
    alice.processBundle(bobRoot, bundle)
    alice.encrypt(bobRoot, bytes("oi")).let { (t, c) -> bob.decrypt(aliceRoot, t, c) }
    val after = bobStore.preKeyIds().toSet()
    assertTrue(used in before)
    assertFalse("prekey de uso único deve sumir", used in after)
    assertTrue(after.size >= E2ee.MIN_PREKEYS)
  }

  @Test fun safety_numbers_match_on_both_sides() {
    val (alice, bob) = pair()
    alice.encrypt(bobRoot, bytes("oi")).let { (t, c) -> bob.decrypt(aliceRoot, t, c) }
    val a = alice.safetyNumber(aliceRoot, bobRoot)
    val b = bob.safetyNumber(bobRoot, aliceRoot)
    assertEquals(60, a!!.length)
    assertEquals(a, b)
  }

  @Test fun identity_change_is_reported() {
    val aliceKv = MapKv()
    var changed: String? = null
    val alice = E2ee(SignalStore(aliceKv) { changed = it })
    val bob1 = E2ee(SignalStore(MapKv()))
    alice.processBundle(bobRoot, bob1.bundle())
    assertEquals(null, changed)
    // Bob reinstala (nova identidade Signal) e Alice recebe bundle novo.
    val bob2 = E2ee(SignalStore(MapKv()))
    alice.resetSession(bobRoot)
    alice.processBundle(bobRoot, bob2.bundle())
    assertEquals(bobRoot, changed)
  }

  @Test fun padding_roundtrip_hides_length() {
    for (n in listOf(0, 1, 159, 160, 161, 1000)) {
      val data = Crypto.randomBytes(n)
      val padded = Padding.pad(data)
      assertEquals(0, padded.size % 160)
      assertArrayEquals(data, Padding.unpad(padded))
    }
    assertEquals(Padding.pad(ByteArray(10)).size, Padding.pad(ByteArray(100)).size)
    assertNotEquals(Padding.pad(ByteArray(10)).size, Padding.pad(ByteArray(200)).size)
  }
}
