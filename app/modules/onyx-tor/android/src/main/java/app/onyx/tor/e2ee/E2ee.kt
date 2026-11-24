package app.onyx.tor.e2ee

import app.onyx.tor.identity.Crypto
import org.json.JSONObject
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.SessionBuilder
import org.signal.libsignal.protocol.SessionCipher
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECKeyPair
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.fingerprint.NumericFingerprintGenerator
import org.signal.libsignal.protocol.kem.KEMKeyPair
import org.signal.libsignal.protocol.kem.KEMKeyType
import org.signal.libsignal.protocol.kem.KEMPublicKey
import org.signal.libsignal.protocol.message.CiphertextMessage
import org.signal.libsignal.protocol.message.PreKeySignalMessage
import org.signal.libsignal.protocol.message.SignalMessage
import org.signal.libsignal.protocol.state.KyberPreKeyRecord
import org.signal.libsignal.protocol.state.PreKeyBundle
import org.signal.libsignal.protocol.state.PreKeyRecord
import org.signal.libsignal.protocol.state.SignedPreKeyRecord

/**
 * Criptografia ponta a ponta 1:1 com a libsignal (PQXDH + Double Ratchet).
 * Endereço Signal de um peer = (chave raiz Onyx, aparelho 1).
 *
 * Todas as operações devem rodar numa única thread (o PeerHub usa um executor
 * dedicado): o Double Ratchet muda o estado a cada mensagem.
 */
class E2ee(private val store: SignalStore) {

  init {
    store.ensureIdentity()
    ensurePreKeys()
  }

  val identityKey: IdentityKey get() = store.identityKeyPair.publicKey

  /** Signed prekey e Kyber prekey de último recurso (id 1) + lote de prekeys de uso único. */
  private fun ensurePreKeys() {
    val identity = store.identityKeyPair
    if (!store.containsSignedPreKey(SIGNED_ID)) {
      val pair = ECKeyPair.generate()
      val sig = identity.privateKey.calculateSignature(pair.publicKey.serialize())
      store.storeSignedPreKey(SIGNED_ID, SignedPreKeyRecord(SIGNED_ID, System.currentTimeMillis(), pair, sig))
    }
    if (!store.containsKyberPreKey(KYBER_ID)) {
      val pair = KEMKeyPair.generate(KEMKeyType.KYBER_1024)
      val sig = identity.privateKey.calculateSignature(pair.publicKey.serialize())
      store.storeKyberPreKey(KYBER_ID, KyberPreKeyRecord(KYBER_ID, System.currentTimeMillis(), pair, sig))
    }
    replenishPreKeys()
  }

  private fun replenishPreKeys() {
    val existing = store.preKeyIds().size
    if (existing >= MIN_PREKEYS) return
    var next = store.getInt("nextPreKeyId", 1)
    repeat(BATCH_PREKEYS - existing) {
      store.storePreKey(next, PreKeyRecord(next, ECKeyPair.generate()))
      next = if (next >= MAX_PREKEY_ID) 1 else next + 1
    }
    store.putInt("nextPreKeyId", next)
  }

  /** Bundle público para quem quer iniciar sessão conosco. */
  fun bundle(): JSONObject {
    replenishPreKeys()
    val identity = store.identityKeyPair
    val signed = store.loadSignedPreKey(SIGNED_ID)
    val kyber = store.loadKyberPreKey(KYBER_ID)
    // Prekey de uso único sorteada (reduz colisão entre pedidos simultâneos).
    val preKeyId = store.preKeyIds().randomOrNull()
    val json = JSONObject()
      .put("reg", store.localRegistrationId)
      .put("ik", Crypto.b64(identity.publicKey.serialize()))
      .put("spkId", SIGNED_ID).put("spk", Crypto.b64(signed.keyPair.publicKey.serialize())).put("spkSig", Crypto.b64(signed.signature))
      .put("kpkId", KYBER_ID).put("kpk", Crypto.b64(kyber.keyPair.publicKey.serialize())).put("kpkSig", Crypto.b64(kyber.signature))
    if (preKeyId != null) {
      json.put("pkId", preKeyId).put("pk", Crypto.b64(store.loadPreKey(preKeyId).keyPair.publicKey.serialize()))
    }
    return json
  }

  fun hasSession(peer: String): Boolean = store.containsSession(address(peer))

  /** Inicia sessão a partir do bundle do peer. A libsignal verifica as assinaturas das prekeys. */
  fun processBundle(peer: String, b: JSONObject) {
    val preKeyId = if (b.has("pkId")) b.getInt("pkId") else PreKeyBundle.NULL_PRE_KEY_ID
    val preKey = if (b.has("pk")) ECPublicKey(Crypto.unb64(b.getString("pk"))) else null
    val bundle = PreKeyBundle(
      b.getInt("reg"), DEVICE_ID,
      preKeyId, preKey,
      b.getInt("spkId"), ECPublicKey(Crypto.unb64(b.getString("spk"))), Crypto.unb64(b.getString("spkSig")),
      IdentityKey(Crypto.unb64(b.getString("ik"))),
      b.getInt("kpkId"), KEMPublicKey(Crypto.unb64(b.getString("kpk"))), Crypto.unb64(b.getString("kpkSig")),
    )
    SessionBuilder(store, address(peer), LOCAL).process(bundle)
  }

  /** Retorna (tipo, ciphertext base64). Tipo 3 = PreKey (primeira mensagem), 2 = normal. */
  fun encrypt(peer: String, plaintext: ByteArray): Pair<Int, String> {
    val msg = SessionCipher(store, LOCAL, address(peer)).encrypt(Padding.pad(plaintext))
    return msg.type to Crypto.b64(msg.serialize())
  }

  fun decrypt(peer: String, type: Int, ciphertext: String): ByteArray {
    val cipher = SessionCipher(store, LOCAL, address(peer))
    val raw = Crypto.unb64(ciphertext)
    val padded = when (type) {
      CiphertextMessage.PREKEY_TYPE -> cipher.decrypt(PreKeySignalMessage(raw))
      CiphertextMessage.WHISPER_TYPE -> cipher.decrypt(SignalMessage(raw))
      else -> throw IllegalArgumentException("tipo de mensagem desconhecido: $type")
    }
    replenishPreKeys() // prekey de uso único pode ter sido consumida
    return Padding.unpad(padded)
  }

  fun resetSession(peer: String) = store.deleteSession(address(peer))

  /** Identidade Signal que temos registrada para o peer (após a primeira sessão). */
  fun remoteIdentity(peer: String): IdentityKey? = store.getIdentity(address(peer))

  /**
   * Número de segurança (60 dígitos) a comparar pessoalmente. Usa as chaves
   * raiz Onyx como identificadores estáveis; é o mesmo nos dois aparelhos.
   */
  fun safetyNumber(myRoot: String, peer: String): String? {
    val remote = remoteIdentity(peer) ?: return null
    val fp = NumericFingerprintGenerator(FINGERPRINT_ITERATIONS)
      .createFor(FINGERPRINT_VERSION, Crypto.unb64(myRoot), identityKey, Crypto.unb64(peer), remote)
    return fp.displayableFingerprint.displayText
  }

  private fun address(peer: String) = SignalProtocolAddress(peer, DEVICE_ID)

  companion object {
    const val DEVICE_ID = 1
    private val LOCAL = SignalProtocolAddress("local", DEVICE_ID)
    const val SIGNED_ID = 1
    const val KYBER_ID = 1
    const val MIN_PREKEYS = 20
    const val BATCH_PREKEYS = 50
    const val MAX_PREKEY_ID = 0xFFFFFF
    const val FINGERPRINT_ITERATIONS = 5200
    const val FINGERPRINT_VERSION = 2
  }
}

/** Padding ISO/IEC 7816-4 em blocos de 160 bytes (esconde o tamanho exato da mensagem). */
object Padding {
  private const val BLOCK = 160

  fun pad(data: ByteArray): ByteArray {
    val size = ((data.size + 1 + BLOCK - 1) / BLOCK) * BLOCK
    val out = ByteArray(size)
    System.arraycopy(data, 0, out, 0, data.size)
    out[data.size] = 0x80.toByte()
    return out
  }

  fun unpad(data: ByteArray): ByteArray {
    var i = data.size - 1
    while (i >= 0 && data[i] == 0.toByte()) i--
    require(i >= 0 && data[i] == 0x80.toByte()) { "padding inválido" }
    return data.copyOf(i)
  }
}
