package app.onyx.tor.identity

import android.content.Context
import app.onyx.tor.KeyVault

/**
 * Identidade local. Guarda (cifrado pelo KeyVault/Android Keystore):
 *   - chave raiz (derivada da frase de 24 palavras; SLIP-0010 sobre a semente BIP-39)
 *   - chave do aparelho (aleatória, por instalação)
 *   - nome de exibição
 *
 * Decisão da Fase 1: a chave raiz fica no aparelho (cifrada) para emitir
 * cartões sem pedir a frase toda vez. Ver docs/decisions/0011.
 */
internal class IdentityStore(context: Context, private val vault: KeyVault) {
  private val bip39 by lazy {
    val words = context.assets.open("bip39-portuguese.txt").bufferedReader().readLines().filter { it.isNotBlank() }
    Bip39(words)
  }

  @Volatile private var cachedRoot: ByteArray? = null
  @Volatile private var cachedDevice: ByteArray? = null

  fun exists(): Boolean = rootPriv() != null && devicePriv() != null

  fun name(): String = vault.get(K_NAME) ?: ""

  fun setName(name: String) = vault.put(K_NAME, IdentityCard.cleanName(name))

  fun rootPublic(): String? = rootPriv()?.let { Crypto.b64(Crypto.publicKey(it)) }

  fun devicePublic(): String? = devicePriv()?.let { Crypto.b64(Crypto.publicKey(it)) }

  /** Cria identidade nova. Retorna as 24 palavras (mostradas UMA vez ao usuário). */
  fun create(name: String): List<String> {
    check(!exists()) { "já existe uma identidade neste aparelho" }
    val words = bip39.generate()
    install(words, name)
    return words
  }

  fun restore(input: String, name: String) {
    check(!exists()) { "já existe uma identidade neste aparelho" }
    val words = Bip39.normalizeInput(input)
    bip39.validate(words)
    install(words, name)
  }

  fun wipe() {
    vault.remove(K_ROOT); vault.remove(K_DEVICE); vault.remove(K_NAME); vault.remove(K_UCERT)
    cachedRoot = null; cachedDevice = null
  }

  fun issueCard(onion: String): IdentityCard {
    val root = rootPriv() ?: throw IllegalStateException("identidade não criada")
    val device = devicePriv() ?: throw IllegalStateException("identidade não criada")
    return IdentityCard.issue(root, Crypto.publicKey(device), onion, name(), System.currentTimeMillis())
  }

  /** Chave do `.onion` do aparelho principal, derivada da frase (ADR 0019). null sem identidade. */
  fun onionKey(): RootDerived.Onion? = rootPriv()?.let { RootDerived.onion(it, 0) }

  fun sealBackup(plain: String): String =
    RootDerived.sealBackup(rootPriv() ?: throw IllegalStateException("identidade não criada"), plain)

  fun openBackup(blob: String): String? = rootPriv()?.let { RootDerived.openBackup(it, blob) }

  /** Registro da rede de supernós assinado pela raiz (ADR 0020). */
  fun signRecord(type: String, ts: Long, body: org.json.JSONObject): org.json.JSONObject =
    app.onyx.tor.net.NetRecords.sign(rootPriv() ?: throw IllegalStateException("identidade não criada"), type, ts, body)

  fun signWithDevice(message: ByteArray): String {
    val device = devicePriv() ?: throw IllegalStateException("identidade não criada")
    return Crypto.b64(Crypto.sign(device, message))
  }

  private fun install(words: List<String>, name: String) {
    val rootPriv = Crypto.slip10MasterKey(bip39.toSeed(words))
    vault.put(K_ROOT, Crypto.b64(rootPriv))
    // Chave de aparelho nova a cada instalação/restauração: aparelhos não compartilham chave.
    vault.put(K_DEVICE, Crypto.b64(Crypto.randomBytes(32)))
    setName(name)
    cachedRoot = null; cachedDevice = null
  }

  private fun rootPriv(): ByteArray? = cachedRoot ?: vault.get(K_ROOT)?.let { Crypto.unb64(it) }?.also { cachedRoot = it }

  private fun devicePriv(): ByteArray? = cachedDevice ?: vault.get(K_DEVICE)?.let { Crypto.unb64(it) }?.also { cachedDevice = it }

  private companion object {
    const val K_ROOT = "identity_root_v1"
    const val K_DEVICE = "identity_device_v1"
    const val K_NAME = "identity_name_v1"
    /** Certificado do cartório da Fase 3 (removido no ADR 0021): só apagado no wipe, se existir. */
    const val K_UCERT = "identity_username_cert_v1"
  }
}
