package app.onyx.tor

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Guarda segredos pequenos (ex.: chave privada do Onion Service) cifrados com
 * AES-256-GCM, usando uma chave que nunca sai do Android Keystore.
 *
 * O texto cifrado fica em SharedPreferences privadas do app; sem a chave do
 * Keystore (presa a este aparelho) ele é inútil.
 */
internal class KeyVault(context: Context, prefsName: String = "onyx_vault") : app.onyx.tor.e2ee.KvStore {
  private val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)

  override fun keys(prefix: String): List<String> = prefs.all.keys.filter { it.startsWith(prefix) }

  override fun get(name: String): String? {
    val stored = prefs.getString(name, null) ?: return null
    return try {
      val raw = Base64.decode(stored, Base64.NO_WRAP)
      val iv = raw.copyOfRange(0, IV_SIZE)
      val ct = raw.copyOfRange(IV_SIZE, raw.size)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
      String(cipher.doFinal(ct), Charsets.UTF_8)
    } catch (e: Exception) {
      null
    }
  }

  override fun put(name: String, value: String) {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    val iv = cipher.iv
    val ct = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    prefs.edit().putString(name, Base64.encodeToString(iv + ct, Base64.NO_WRAP)).apply()
  }

  override fun remove(name: String) {
    prefs.edit().remove(name).apply()
  }

  /** Apaga todas as entradas deste arquivo (a chave do Keystore permanece). */
  fun clear() {
    prefs.edit().clear().apply()
  }

  private fun secretKey(): SecretKey {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }

    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  private companion object {
    const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val KEY_ALIAS = "onyx_vault_key_v1"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_SIZE = 12
    const val TAG_BITS = 128
  }
}
