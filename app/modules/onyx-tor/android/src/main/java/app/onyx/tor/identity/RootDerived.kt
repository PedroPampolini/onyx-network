package app.onyx.tor.identity

import org.bouncycastle.crypto.digests.SHA3Digest
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Chaves derivadas da chave RAIZ (logo, das 24 palavras) — ADR 0019.
 * Cada uso tem o próprio rótulo (HMAC-SHA512 com a raiz como chave), então uma chave derivada
 * não revela a raiz nem as outras.
 */
object RootDerived {
  data class Onion(val keyBlob: String, val address: String)

  /**
   * Chave do Onion Service do aparelho `index` (0 = aparelho principal). Mesma frase => mesmo `.onion`.
   * `keyBlob` vai direto para ADD_ONION ("ED25519-V3:" + base64 da chave expandida de 64 bytes).
   */
  fun onion(rootPriv: ByteArray, index: Int = 0): Onion {
    val seed = Crypto.hmacSha512(rootPriv, "onyx-onion-v1|$index".toByteArray(Charsets.US_ASCII)).copyOfRange(0, 32)
    // Chave expandida Ed25519 (RFC 8032 §5.1.5): SHA-512(semente), escalar "clampado" + prefixo.
    val h = MessageDigest.getInstance("SHA-512").digest(seed)
    h[0] = (h[0].toInt() and 248).toByte()
    h[31] = ((h[31].toInt() and 127) or 64).toByte()
    return Onion("ED25519-V3:" + Base64.getEncoder().encodeToString(h), onionAddress(Crypto.publicKey(seed)))
  }

  /** Endereço v3 (rend-spec-v3 §6): base32(pub || CHECKSUM[:2] || 0x03), sem ".onion". */
  fun onionAddress(pub: ByteArray): String {
    require(pub.size == 32)
    val d = SHA3Digest(256)
    val label = ".onion checksum".toByteArray(Charsets.US_ASCII)
    d.update(label, 0, label.size)
    d.update(pub, 0, 32)
    d.update(3.toByte())
    val sum = ByteArray(32).also { d.doFinal(it, 0) }
    return base32(pub + sum.copyOfRange(0, 2) + byteArrayOf(3))
  }

  // ---------------------------------------------------------------- backup

  private const val BACKUP_PREFIX = "obk1."

  private fun backupKey(rootPriv: ByteArray) =
    Crypto.hmacSha512(rootPriv, "onyx-backup-v1".toByteArray(Charsets.US_ASCII)).copyOfRange(0, 32)

  private fun aad(rootPriv: ByteArray) = "onyx-backup-v1|${Crypto.b64(Crypto.publicKey(rootPriv))}".toByteArray(Charsets.US_ASCII)

  /** Cifra o backup (AES-256-GCM). Só quem tem a frase abre; o supernó guarda sem ler. */
  fun sealBackup(rootPriv: ByteArray, plain: String): String {
    val iv = Crypto.randomBytes(12)
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(backupKey(rootPriv), "AES"), GCMParameterSpec(128, iv))
    c.updateAAD(aad(rootPriv))
    return BACKUP_PREFIX + Crypto.b64(iv + c.doFinal(plain.toByteArray(Charsets.UTF_8)))
  }

  /** null = não é um backup desta identidade (ou foi adulterado). */
  fun openBackup(rootPriv: ByteArray, blob: String): String? = try {
    require(blob.startsWith(BACKUP_PREFIX))
    val raw = Crypto.unb64(blob.removePrefix(BACKUP_PREFIX))
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, SecretKeySpec(backupKey(rootPriv), "AES"), GCMParameterSpec(128, raw, 0, 12))
    c.updateAAD(aad(rootPriv))
    String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)
  } catch (e: Exception) {
    null
  }

  private fun base32(data: ByteArray): String {
    val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
    val sb = StringBuilder()
    var acc = 0
    var bits = 0
    for (b in data) {
      acc = (acc shl 8) or (b.toInt() and 0xff)
      bits += 8
      while (bits >= 5) {
        bits -= 5
        sb.append(alphabet[(acc shr bits) and 31])
      }
    }
    if (bits > 0) sb.append(alphabet[(acc shl (5 - bits)) and 31])
    return sb.toString()
  }
}
