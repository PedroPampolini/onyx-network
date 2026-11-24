package app.onyx.tor.identity

import java.text.Normalizer
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * BIP-39: frase mnemônica de 24 palavras (256 bits de entropia + 8 de checksum)
 * e derivação da semente com PBKDF2-HMAC-SHA512 (2048 iterações).
 * A lista de palavras é injetada (português no app; inglês nos testes de vetor oficial).
 */
class Bip39(private val words: List<String>) {
  private val index: Map<String, Int> = words.withIndex().associate { it.value to it.index }

  init {
    require(words.size == 2048) { "lista BIP-39 precisa de 2048 palavras" }
  }

  fun generate(): List<String> = fromEntropy(Crypto.randomBytes(32))

  fun fromEntropy(entropy: ByteArray): List<String> {
    require(entropy.size in setOf(16, 20, 24, 28, 32)) { "entropia inválida" }
    val checksumBits = entropy.size * 8 / 32
    val hash = Crypto.sha256(entropy)
    val bits = BooleanArray(entropy.size * 8 + checksumBits)
    for (i in 0 until entropy.size * 8) bits[i] = bit(entropy, i)
    for (i in 0 until checksumBits) bits[entropy.size * 8 + i] = bit(hash, i)
    return (0 until bits.size / 11).map { w ->
      var v = 0
      for (b in 0 until 11) v = (v shl 1) or (if (bits[w * 11 + b]) 1 else 0)
      words[v]
    }
  }

  /** Valida palavras e checksum. Lança IllegalArgumentException com motivo legível. */
  fun validate(mnemonic: List<String>) {
    require(mnemonic.size in setOf(12, 15, 18, 21, 24)) { "a frase precisa ter 24 palavras" }
    val bits = BooleanArray(mnemonic.size * 11)
    mnemonic.forEachIndexed { w, word ->
      val v = index[word] ?: throw IllegalArgumentException("palavra desconhecida: \"$word\"")
      for (b in 0 until 11) bits[w * 11 + b] = (v shr (10 - b)) and 1 == 1
    }
    val entBits = bits.size * 32 / 33
    val entropy = ByteArray(entBits / 8)
    for (i in 0 until entBits) if (bits[i]) entropy[i / 8] = (entropy[i / 8].toInt() or (0x80 ushr (i % 8))).toByte()
    val hash = Crypto.sha256(entropy)
    for (i in 0 until bits.size - entBits) {
      require(bits[entBits + i] == bit(hash, i)) { "frase inválida (checksum não confere)" }
    }
  }

  fun toSeed(mnemonic: List<String>, passphrase: String = ""): ByteArray {
    val phrase = Normalizer.normalize(mnemonic.joinToString(" "), Normalizer.Form.NFKD)
    val salt = Normalizer.normalize("mnemonic$passphrase", Normalizer.Form.NFKD)
    val spec = PBEKeySpec(phrase.toCharArray(), salt.toByteArray(Charsets.UTF_8), 2048, 512)
    return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512").generateSecret(spec).encoded
  }

  companion object {
    fun normalizeInput(text: String): List<String> =
      text.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }

    private fun bit(data: ByteArray, i: Int): Boolean = (data[i / 8].toInt() shr (7 - i % 8)) and 1 == 1
  }
}
