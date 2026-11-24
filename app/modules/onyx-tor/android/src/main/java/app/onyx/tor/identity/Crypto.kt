package app.onyx.tor.identity

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Primitivas usadas pela identidade. Nada aqui é algoritmo próprio:
 * Ed25519 (RFC 8032, via BouncyCastle), SHA-256, HMAC-SHA512 e base64url.
 */
object Crypto {
  private val random = SecureRandom()

  fun randomBytes(n: Int): ByteArray = ByteArray(n).also { random.nextBytes(it) }

  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  fun hmacSha512(key: ByteArray, data: ByteArray): ByteArray {
    val mac = Mac.getInstance("HmacSHA512")
    mac.init(SecretKeySpec(key, "HmacSHA512"))
    return mac.doFinal(data)
  }

  // base64url sem padding (RFC 4648 §5). Implementação própria porque java.util.Base64
  // exige API 26 (o app suporta 24) e android.util.Base64 não existe em testes JVM.
  private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  private val DECODE = IntArray(128) { -1 }.also { t -> ALPHABET.forEachIndexed { i, c -> t[c.code] = i } }

  fun b64(data: ByteArray): String {
    val sb = StringBuilder((data.size * 4 + 2) / 3)
    var i = 0
    while (i < data.size) {
      val b0 = data[i].toInt() and 0xff
      val b1 = if (i + 1 < data.size) data[i + 1].toInt() and 0xff else 0
      val b2 = if (i + 2 < data.size) data[i + 2].toInt() and 0xff else 0
      sb.append(ALPHABET[b0 shr 2])
      sb.append(ALPHABET[((b0 and 3) shl 4) or (b1 shr 4)])
      if (i + 1 < data.size) sb.append(ALPHABET[((b1 and 0xf) shl 2) or (b2 shr 6)])
      if (i + 2 < data.size) sb.append(ALPHABET[b2 and 0x3f])
      i += 3
    }
    return sb.toString()
  }

  /** Lança IllegalArgumentException em entrada inválida. */
  fun unb64(text: String): ByteArray {
    require(text.length % 4 != 1) { "base64url inválido" }
    val out = ByteArray(text.length * 3 / 4)
    var acc = 0
    var bits = 0
    var n = 0
    for (c in text) {
      val v = if (c.code < 128) DECODE[c.code] else -1
      require(v >= 0) { "base64url inválido" }
      acc = (acc shl 6) or v
      bits += 6
      if (bits >= 8) {
        bits -= 8
        out[n++] = (acc shr bits).toByte()
      }
    }
    return out.copyOf(n)
  }

  /** Chave pública Ed25519 (32 bytes) a partir da privada (semente de 32 bytes). */
  fun publicKey(privateSeed: ByteArray): ByteArray =
    Ed25519PrivateKeyParameters(privateSeed, 0).generatePublicKey().encoded

  fun sign(privateSeed: ByteArray, message: ByteArray): ByteArray {
    val signer = Ed25519Signer()
    signer.init(true, Ed25519PrivateKeyParameters(privateSeed, 0))
    signer.update(message, 0, message.size)
    return signer.generateSignature()
  }

  fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    if (publicKey.size != 32 || signature.size != 64) return false
    return try {
      val verifier = Ed25519Signer()
      verifier.init(false, Ed25519PublicKeyParameters(publicKey, 0))
      verifier.update(message, 0, message.size)
      verifier.verifySignature(signature)
    } catch (e: Exception) {
      false
    }
  }

  /** Chave mestra Ed25519 pela SLIP-0010 (IL de HMAC-SHA512("ed25519 seed", seed)). */
  fun slip10MasterKey(seed: ByteArray): ByteArray =
    hmacSha512("ed25519 seed".toByteArray(Charsets.US_ASCII), seed).copyOfRange(0, 32)
}
