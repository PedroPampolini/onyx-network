package app.onyx.tor.e2ee

import app.onyx.tor.identity.Crypto
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.IdentityKeyPair
import org.signal.libsignal.protocol.InvalidKeyIdException
import org.signal.libsignal.protocol.NoSessionException
import org.signal.libsignal.protocol.ReusedBaseKeyException
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.groups.state.SenderKeyRecord
import org.signal.libsignal.protocol.state.IdentityKeyStore
import org.signal.libsignal.protocol.state.KyberPreKeyRecord
import org.signal.libsignal.protocol.state.PreKeyRecord
import org.signal.libsignal.protocol.state.SessionRecord
import org.signal.libsignal.protocol.state.SignalProtocolStore
import org.signal.libsignal.protocol.state.SignedPreKeyRecord
import java.util.UUID

/** Armazenamento chave-valor de strings. No Android: KeyVault (cifrado pelo Keystore). */
interface KvStore {
  fun get(name: String): String?
  fun put(name: String, value: String)
  fun remove(name: String)
  fun keys(prefix: String): List<String>
}

/** Implementação em memória (testes). */
class MapKv : KvStore {
  private val map = java.util.concurrent.ConcurrentHashMap<String, String>()
  override fun get(name: String) = map[name]
  override fun put(name: String, value: String) { map[name] = value }
  override fun remove(name: String) { map.remove(name) }
  override fun keys(prefix: String) = map.keys.filter { it.startsWith(prefix) }
}

/**
 * Estado persistente do protocolo Signal (sessões, prekeys, identidades confiadas).
 * Cada registro é serializado pela própria libsignal e guardado em base64 no KvStore.
 *
 * Confiança em identidades: TOFU (primeira vista vale). Uma troca de identidade
 * remota é aceita, mas notificada por `onIdentityChanged` para a UI alertar.
 */
class SignalStore(
  private val kv: KvStore,
  private val onIdentityChanged: (name: String) -> Unit = {},
) : SignalProtocolStore {

  // ------------------------------------------------------------- identidade local

  @Synchronized
  fun ensureIdentity() {
    if (kv.get(K_IDENTITY) == null) {
      kv.put(K_IDENTITY, Crypto.b64(IdentityKeyPair.generate().serialize()))
      // registrationId: 14 bits, como no Signal.
      kv.put(K_REG_ID, ((Crypto.randomBytes(2).let { (it[0].toInt() and 0x3f shl 8) or (it[1].toInt() and 0xff) }) + 1).toString())
    }
  }

  @Synchronized
  override fun getIdentityKeyPair(): IdentityKeyPair =
    IdentityKeyPair(Crypto.unb64(kv.get(K_IDENTITY) ?: throw IllegalStateException("identidade Signal não criada")))

  @Synchronized
  override fun getLocalRegistrationId(): Int = kv.get(K_REG_ID)?.toInt() ?: throw IllegalStateException("registrationId ausente")

  // ------------------------------------------------------------ identidades remotas

  @Synchronized
  override fun saveIdentity(address: SignalProtocolAddress, identityKey: IdentityKey): IdentityKeyStore.IdentityChange {
    val key = K_REMOTE_ID + address.name
    val previous = kv.get(key)
    val encoded = Crypto.b64(identityKey.serialize())
    kv.put(key, encoded)
    return if (previous != null && previous != encoded) {
      onIdentityChanged(address.name)
      IdentityKeyStore.IdentityChange.REPLACED_EXISTING
    } else {
      IdentityKeyStore.IdentityChange.NEW_OR_UNCHANGED
    }
  }

  // TOFU: confia sempre; mudanças são sinalizadas em saveIdentity.
  override fun isTrustedIdentity(address: SignalProtocolAddress, identityKey: IdentityKey, direction: IdentityKeyStore.Direction) = true

  @Synchronized
  override fun getIdentity(address: SignalProtocolAddress): IdentityKey? =
    kv.get(K_REMOTE_ID + address.name)?.let { IdentityKey(Crypto.unb64(it)) }

  // --------------------------------------------------------------------- prekeys

  @Synchronized
  override fun loadPreKey(preKeyId: Int): PreKeyRecord =
    kv.get(K_PREKEY + preKeyId)?.let { PreKeyRecord(Crypto.unb64(it)) } ?: throw InvalidKeyIdException("prekey $preKeyId não existe")

  @Synchronized
  override fun storePreKey(preKeyId: Int, record: PreKeyRecord) = kv.put(K_PREKEY + preKeyId, Crypto.b64(record.serialize()))

  @Synchronized
  override fun containsPreKey(preKeyId: Int) = kv.get(K_PREKEY + preKeyId) != null

  @Synchronized
  override fun removePreKey(preKeyId: Int) = kv.remove(K_PREKEY + preKeyId)

  @Synchronized
  fun preKeyIds(): List<Int> = kv.keys(K_PREKEY).mapNotNull { it.removePrefix(K_PREKEY).toIntOrNull() }

  @Synchronized
  override fun loadSignedPreKey(signedPreKeyId: Int): SignedPreKeyRecord =
    kv.get(K_SIGNED + signedPreKeyId)?.let { SignedPreKeyRecord(Crypto.unb64(it)) }
      ?: throw InvalidKeyIdException("signed prekey $signedPreKeyId não existe")

  @Synchronized
  override fun loadSignedPreKeys(): List<SignedPreKeyRecord> =
    kv.keys(K_SIGNED).mapNotNull { k -> kv.get(k)?.let { SignedPreKeyRecord(Crypto.unb64(it)) } }

  @Synchronized
  override fun storeSignedPreKey(signedPreKeyId: Int, record: SignedPreKeyRecord) =
    kv.put(K_SIGNED + signedPreKeyId, Crypto.b64(record.serialize()))

  @Synchronized
  override fun containsSignedPreKey(signedPreKeyId: Int) = kv.get(K_SIGNED + signedPreKeyId) != null

  @Synchronized
  override fun removeSignedPreKey(signedPreKeyId: Int) = kv.remove(K_SIGNED + signedPreKeyId)

  @Synchronized
  override fun loadKyberPreKey(kyberPreKeyId: Int): KyberPreKeyRecord =
    kv.get(K_KYBER + kyberPreKeyId)?.let { KyberPreKeyRecord(Crypto.unb64(it)) }
      ?: throw InvalidKeyIdException("kyber prekey $kyberPreKeyId não existe")

  @Synchronized
  override fun loadKyberPreKeys(): List<KyberPreKeyRecord> =
    kv.keys(K_KYBER).mapNotNull { k -> kv.get(k)?.let { KyberPreKeyRecord(Crypto.unb64(it)) } }

  @Synchronized
  override fun storeKyberPreKey(kyberPreKeyId: Int, record: KyberPreKeyRecord) =
    kv.put(K_KYBER + kyberPreKeyId, Crypto.b64(record.serialize()))

  @Synchronized
  override fun containsKyberPreKey(kyberPreKeyId: Int) = kv.get(K_KYBER + kyberPreKeyId) != null

  /**
   * A Kyber prekey é de "último recurso" (reutilizável). Para não aceitar o mesmo
   * handshake duas vezes, guardamos as chaves-base já vistas com cada par (kyber, signed).
   */
  @Synchronized
  override fun markKyberPreKeyUsed(kyberPreKeyId: Int, signedPreKeyId: Int, baseKey: ECPublicKey) {
    val key = "$K_KYBER_USED$kyberPreKeyId.$signedPreKeyId"
    val seen = kv.get(key)?.split(',')?.filter { it.isNotEmpty() }.orEmpty()
    val b = Crypto.b64(baseKey.serialize())
    if (b in seen) throw ReusedBaseKeyException("chave-base reutilizada")
    kv.put(key, (seen.takeLast(MAX_USED_BASE_KEYS - 1) + b).joinToString(","))
  }

  // -------------------------------------------------------------------- sessões

  private fun sessionKey(a: SignalProtocolAddress) = "$K_SESSION${a.name}.${a.deviceId}"

  @Synchronized
  override fun loadSession(address: SignalProtocolAddress): SessionRecord =
    kv.get(sessionKey(address))?.let { SessionRecord(Crypto.unb64(it)) } ?: SessionRecord()

  @Synchronized
  override fun loadExistingSessions(addresses: List<SignalProtocolAddress>): List<SessionRecord> =
    addresses.map { a -> kv.get(sessionKey(a))?.let { SessionRecord(Crypto.unb64(it)) } ?: throw NoSessionException("sem sessão com $a") }

  @Synchronized
  override fun getSubDeviceSessions(name: String): List<Int> =
    kv.keys("$K_SESSION$name.").mapNotNull { it.substringAfterLast('.').toIntOrNull() }.filter { it != 1 }

  @Synchronized
  override fun storeSession(address: SignalProtocolAddress, record: SessionRecord) =
    kv.put(sessionKey(address), Crypto.b64(record.serialize()))

  @Synchronized
  override fun containsSession(address: SignalProtocolAddress): Boolean {
    val raw = kv.get(sessionKey(address)) ?: return false
    return SessionRecord(Crypto.unb64(raw)).hasSenderChain()
  }

  @Synchronized
  override fun deleteSession(address: SignalProtocolAddress) = kv.remove(sessionKey(address))

  @Synchronized
  override fun deleteAllSessions(name: String) = kv.keys("$K_SESSION$name.").forEach { kv.remove(it) }

  // ---------------------------------------------- sender keys (grupos — não usado ainda)

  @Synchronized
  override fun storeSenderKey(sender: SignalProtocolAddress, distributionId: UUID, record: SenderKeyRecord) =
    kv.put("$K_SENDER${sender.name}.${sender.deviceId}.$distributionId", Crypto.b64(record.serialize()))

  @Synchronized
  override fun loadSenderKey(sender: SignalProtocolAddress, distributionId: UUID): SenderKeyRecord? =
    kv.get("$K_SENDER${sender.name}.${sender.deviceId}.$distributionId")?.let { SenderKeyRecord(Crypto.unb64(it)) }

  // ----------------------------------------------------------------- metadados

  @Synchronized
  fun getInt(name: String, default: Int): Int = kv.get(K_META + name)?.toIntOrNull() ?: default

  @Synchronized
  fun metaGet(name: String): String? = kv.get(K_META + name)

  @Synchronized
  fun metaPut(name: String, value: String) = kv.put(K_META + name, value)

  @Synchronized
  fun metaRemove(name: String) = kv.remove(K_META + name)

  @Synchronized
  fun metaKeys(prefix: String): List<String> = kv.keys(K_META + prefix).map { it.removePrefix(K_META) }

  @Synchronized
  fun putInt(name: String, value: Int) = kv.put(K_META + name, value.toString())

  private companion object {
    const val K_IDENTITY = "identity"
    const val K_REG_ID = "regId"
    const val K_REMOTE_ID = "rid."
    const val K_PREKEY = "pk."
    const val K_SIGNED = "spk."
    const val K_KYBER = "kpk."
    const val K_KYBER_USED = "kused."
    const val K_SESSION = "sess."
    const val K_SENDER = "sk."
    const val K_META = "meta."
    const val MAX_USED_BASE_KEYS = 500
  }
}
