package app.onyx.tor

import app.onyx.tor.e2ee.E2ee
import app.onyx.tor.e2ee.MapKv
import app.onyx.tor.e2ee.SignalStore
import app.onyx.tor.identity.Crypto
import app.onyx.tor.identity.IdentityCard
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.signal.libsignal.protocol.message.CiphertextMessage

class MailboxEnvelopeTest {
  /** Uma pessoa: chaves Onyx (raiz + aparelho), cartão e estado Signal. */
  private class Person(onionChar: Char, name: String) {
    val rootSeed = Crypto.randomBytes(32)
    val deviceSeed = Crypto.randomBytes(32)
    val e2ee = E2ee(SignalStore(MapKv()))
    val card = IdentityCard.issue(rootSeed, Crypto.publicKey(deviceSeed), onionChar.toString().repeat(56), name, 1_700_000_000_000)
    val root get() = card.root
    fun sign(msg: ByteArray) = Crypto.b64(Crypto.sign(deviceSeed, msg))
    fun seal(to: String, id: String, text: String) =
      MailboxEnvelope.seal(e2ee, to, id, text.toByteArray(), { card.encode() }, ::sign)
    fun keyRecord(b: JSONObject) = MailboxEnvelope.keyRecord(b, card.encode(), ::sign)
  }

  private fun text(o: MailboxEnvelope.Opened) = String(o.plaintext)

  /** Alice inicia com um pacote de chaves que Bob publicou no supernó. */
  private fun startConversation(alice: Person, bob: Person) {
    val (_, b) = bob.e2ee.publishBundles(1).single()
    alice.e2ee.processBundle(bob.root, MailboxEnvelope.verifyKeyRecord(bob.root, bob.keyRecord(b)))
  }

  @Test fun offline_conversation_roundtrip() {
    val alice = Person('a', "Alice")
    val bob = Person('b', "Bob")
    startConversation(alice, bob)

    val env1 = alice.seal(bob.root, "id-1", "oi, você estava offline")
    assertEquals(CiphertextMessage.PREKEY_TYPE, JSONObject(env1).getInt("ty"))
    val o1 = MailboxEnvelope.open(bob.e2ee, alice.root, env1)
    assertEquals("oi, você estava offline", text(o1))
    assertEquals(alice.root, o1.card!!.root) // remetente identificado pelo cartão verificado

    // Bob responde (já há sessão): mensagem normal, sem cartão.
    val env2 = bob.seal(alice.root, "id-2", "recebi!")
    assertEquals(CiphertextMessage.WHISPER_TYPE, JSONObject(env2).getInt("ty"))
    assertFalse(JSONObject(env2).has("card"))
    val o2 = MailboxEnvelope.open(alice.e2ee, bob.root, env2)
    assertEquals("recebi!", text(o2))
    assertNull(o2.card)
  }

  @Test fun supernode_cannot_relabel_sender() {
    val alice = Person('a', "Alice")
    val bob = Person('b', "Bob")
    val mallory = Person('m', "Mallory")
    startConversation(mallory, bob)
    val env = mallory.seal(bob.root, "id-1", "sou a Alice, confia")
    // O supernó diz que veio da Alice: o cartão dentro do envelope é do Mallory → rejeitado.
    try {
      MailboxEnvelope.open(bob.e2ee, alice.root, env)
      fail("deveria rejeitar")
    } catch (e: IllegalArgumentException) {
      assertTrue(e.message!!.contains("cartão não corresponde"))
    }
  }

  @Test fun card_of_someone_else_with_my_signal_key_is_rejected() {
    val alice = Person('a', "Alice")
    val bob = Person('b', "Bob")
    val mallory = Person('m', "Mallory")
    startConversation(mallory, bob)
    // Mallory coloca o cartão da Alice no envelope, mas não tem a chave de aparelho dela.
    val forged = JSONObject(mallory.seal(bob.root, "id-1", "sou a Alice")).put("card", alice.card.encode()).toString()
    try {
      MailboxEnvelope.open(bob.e2ee, alice.root, forged)
      fail("deveria rejeitar")
    } catch (e: IllegalArgumentException) {
      assertTrue(e.message!!.contains("não assinada pelo aparelho"))
    }
  }

  @Test fun key_record_must_belong_to_owner() {
    val bob = Person('b', "Bob")
    val mallory = Person('m', "Mallory")
    val (_, b) = mallory.e2ee.publishBundles(1).single()
    val record = mallory.keyRecord(b)
    assertNotNull(MailboxEnvelope.verifyKeyRecord(mallory.root, record))
    try {
      MailboxEnvelope.verifyKeyRecord(bob.root, record) // supernó entrega chaves do Mallory como se fossem do Bob
      fail("deveria rejeitar")
    } catch (e: IllegalArgumentException) {
      assertTrue(e.message!!.contains("outra identidade"))
    }
    val tampered = JSONObject(record).also { it.getJSONObject("b").put("ik", Crypto.b64(Crypto.randomBytes(33))) }.toString()
    try {
      MailboxEnvelope.verifyKeyRecord(mallory.root, tampered)
      fail("deveria rejeitar")
    } catch (e: IllegalArgumentException) { /* ok */ }
  }

  @Test fun published_prekeys_are_never_handed_out_directly() {
    val bob = Person('b', "Bob")
    val published = bob.e2ee.publishBundles(10).map { it.first }.toSet()
    repeat(200) {
      val b = bob.e2ee.bundle()
      if (b.has("pkId")) assertFalse("prekey publicada entregue direto", b.getInt("pkId") in published)
    }
    assertEquals(10, bob.e2ee.publishedCount())
  }

  @Test fun fallback_bundle_without_one_time_prekey_works() {
    val alice = Person('a', "Alice")
    val bob = Person('b', "Bob")
    val fb = bob.e2ee.fallbackBundle()
    assertFalse(fb.has("pkId"))
    alice.e2ee.processBundle(bob.root, MailboxEnvelope.verifyKeyRecord(bob.root, bob.keyRecord(fb)))
    assertEquals("ok", text(MailboxEnvelope.open(bob.e2ee, alice.root, alice.seal(bob.root, "id-1", "ok"))))
  }
}
