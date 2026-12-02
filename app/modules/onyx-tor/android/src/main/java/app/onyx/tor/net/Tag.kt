package app.onyx.tor.net

import app.onyx.tor.identity.Crypto
import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Tag de 6 dígitos (`pedro#123456`, ADR 0021) — idêntica a Onyx-Backend/src/net/tag.ts (vetores conferem):
 *   h = Argon2id("onyx-tag-v2|<raiz>|<nome>|<nonce>", sal = SHA-256("onyx-tag-v2")[0..16], 19 MiB, 2 iterações, p=1, 32 bytes)
 *   válida se h começa com DIFFICULTY bits zero; tag = uint32BE(h[4..8]) mod 1 000 000.
 * A tag é da chave E do nome de usuário: trocar de nome = prova nova = tag nova (senão quem tivesse a mesma tag
 * por acaso viraria "qualquer-nome#tag" só renomeando). Conferir custa um Argon2id.
 */
object Tag {
  const val MEMORY_KIB = 19456
  const val ITERATIONS = 2
  const val DIFFICULTY = 6
  val SALT: ByteArray = Crypto.sha256("onyx-tag-v2".toByteArray(Charsets.UTF_8)).copyOf(16)
  private val NONCE = Regex("^[A-Za-z0-9_-]{1,24}$")
  private val TAG = Regex("^\\d{6}$")
  private val NAME = Regex("^(?!\\.)(?!.*\\.\\.)(?!.*\\.$)[a-z0-9_.]{3,20}$")
  private val cache = ConcurrentHashMap<String, String>()

  fun hash(author: String, name: String, nonce: String): ByteArray {
    val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
      .withVersion(Argon2Parameters.ARGON2_VERSION_13)
      .withIterations(ITERATIONS)
      .withMemoryAsKB(MEMORY_KIB)
      .withParallelism(1)
      .withSalt(SALT)
      .build()
    val gen = Argon2BytesGenerator().apply { init(params) }
    val out = ByteArray(32)
    gen.generateBytes("onyx-tag-v2|$author|$name|$nonce".toByteArray(Charsets.UTF_8), out)
    return out
  }

  fun leadingZeroBits(h: ByteArray): Int {
    var n = 0
    for (b in h) {
      val v = b.toInt() and 0xff
      if (v == 0) { n += 8; continue }
      return n + Integer.numberOfLeadingZeros(v) - 24
    }
    return n
  }

  fun tagOf(h: ByteArray): String {
    val u = ((h[4].toLong() and 0xff) shl 24) or ((h[5].toLong() and 0xff) shl 16) or ((h[6].toLong() and 0xff) shl 8) or (h[7].toLong() and 0xff)
    return (u % 1_000_000).toString().padStart(6, '0')
  }

  /** null = nonce não vale. */
  fun tagFor(author: String, name: String, nonce: String): String? {
    if (!NONCE.matches(nonce) || !isValidName(name)) return null
    val h = hash(author, name, nonce)
    return if (leadingZeroBits(h) >= DIFFICULTY) tagOf(h) else null
  }

  /** Confere a prova (com cache: cada conferência nova custa um Argon2id). */
  fun verify(author: String, name: String, nonce: String, tag: String): Boolean {
    if (!TAG.matches(tag) || !NONCE.matches(nonce) || !isValidName(name)) return false
    val k = "$author|$name|$nonce"
    val t = cache[k] ?: (tagFor(author, name, nonce) ?: "").also { if (cache.size < 5000) cache[k] = it }
    return t == tag
  }

  /**
   * Procura um nonce válido (≈ 2^DIFFICULTY tentativas). `onTry(tentativas)` a cada tentativa; `cancelled()` interrompe.
   * Nonces em base 36 a partir de `start` (o mesmo formato do supernó).
   */
  fun mine(author: String, name: String, start: Long = 0, onTry: (Long) -> Unit = {}, cancelled: () -> Boolean = { false }): Pair<String, String>? {
    require(isValidName(name)) { "nome de usuário inválido" }
    var i = start
    while (!cancelled()) {
      val nonce = i.toString(36)
      val h = hash(author, name, nonce)
      onTry(i - start + 1)
      if (leadingZeroBits(h) >= DIFFICULTY) return nonce to tagOf(h)
      i++
    }
    return null
  }

  /** Minúsculas e sem acentos (não remove caracteres inválidos: o usuário vê o erro). */
  fun normalizeName(s: String): String =
    Normalizer.normalize(s, Normalizer.Form.NFD).replace(Regex("\\p{M}"), "").lowercase(Locale.ROOT).trim()

  fun isValidName(s: String) = NAME.matches(s)
}
