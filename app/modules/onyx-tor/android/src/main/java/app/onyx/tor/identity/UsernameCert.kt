package app.onyx.tor.identity

import org.json.JSONObject
import java.security.MessageDigest

/**
 * Certificado de @username emitido pelo cartório (supernó) — formato idêntico a
 * Onyx-Backend/src/registry/certificate.ts.
 *
 * Transporte: "onyxu1:" + base64url(JSON {v, u, root, ts, idx, reg, sig}).
 * Bytes assinados pela chave do cartório: "onyx-uname-v1|u|root|ts|idx".
 * O app confere contra a chave do cartório configurada (app.json → extra.supernode.registryKey),
 * então funciona OFFLINE (ex.: ao escanear um QR sem o supernó no ar).
 */
data class UsernameCert(val u: String, val root: String, val ts: Long, val idx: Long, val reg: String, val sig: String) {
  companion object {
    const val PREFIX = "onyxu1:"
    private val USERNAME = Regex("^[a-z0-9_]{3,20}$")

    fun signedBytes(u: String, root: String, ts: Long, idx: Long): ByteArray =
      "onyx-uname-v1|$u|$root|$ts|$idx".toByteArray(Charsets.US_ASCII)

    /** Decodifica e verifica. Lança IllegalArgumentException com motivo legível. */
    fun decodeVerified(text: String, registryKey: String): UsernameCert {
      require(text.startsWith(PREFIX)) { "não é um certificado de username" }
      val j = try {
        JSONObject(String(Crypto.unb64(text.removePrefix(PREFIX)), Charsets.UTF_8))
      } catch (e: Exception) {
        throw IllegalArgumentException("certificado corrompido")
      }
      require(j.optInt("v") == 1) { "versão de certificado não suportada" }
      val c = UsernameCert(j.getString("u"), j.getString("root"), j.getLong("ts"), j.getLong("idx"), j.getString("reg"), j.getString("sig"))
      require(USERNAME.matches(c.u)) { "username inválido no certificado" }
      require(c.reg == registryKey) { "certificado de outro cartório" }
      val ok = try {
        Crypto.verify(Crypto.unb64(registryKey), signedBytes(c.u, c.root, c.ts, c.idx), Crypto.unb64(c.sig))
      } catch (e: IllegalArgumentException) {
        false
      }
      require(ok) { "assinatura do certificado inválida" }
      return c
    }
  }
}

/**
 * Log de transparência do cartório — RFC 6962/9162 (igual a Onyx-Backend/src/registry/merkle.ts).
 * Verifica que um certificado está no log descrito por um "signed tree head" assinado pelo cartório.
 */
object TransparencyLog {
  private fun sha256(vararg parts: ByteArray): ByteArray {
    val md = MessageDigest.getInstance("SHA-256")
    parts.forEach { md.update(it) }
    return md.digest()
  }

  fun leafHash(data: ByteArray) = sha256(byteArrayOf(0), data)
  fun nodeHash(l: ByteArray, r: ByteArray) = sha256(byteArrayOf(1), l, r)

  fun sthSignedBytes(size: Long, root: String, ts: Long) = "onyx-sth-v1|$size|$root|$ts".toByteArray(Charsets.US_ASCII)

  fun verifyInclusion(leaf: ByteArray, index: Long, size: Long, proof: List<ByteArray>, root: ByteArray): Boolean {
    if (index >= size || index < 0) return false
    var fn = index
    var sn = size - 1
    var r = leaf
    for (p in proof) {
      if (sn == 0L) return false
      if (fn % 2 == 1L || fn == sn) {
        r = nodeHash(p, r)
        if (fn % 2 == 0L) {
          while (fn % 2 == 0L && fn != 0L) { fn /= 2; sn /= 2 }
        }
      } else {
        r = nodeHash(r, p)
      }
      fn /= 2; sn /= 2
    }
    return sn == 0L && r.contentEquals(root)
  }

  /**
   * Prova de consistência (RFC 9162 §2.1.4.2): o log de tamanho `second` é uma extensão do log de
   * tamanho `first` — o cartório não reescreveu nem apagou registros antigos.
   */
  fun verifyConsistency(first: Long, second: Long, firstRoot: ByteArray, secondRoot: ByteArray, proof: List<ByteArray>): Boolean {
    if (first < 0 || first > second) return false
    if (first == 0L) return proof.isEmpty()
    if (first == second) return proof.isEmpty() && firstRoot.contentEquals(secondRoot)
    val path = if (first and (first - 1) == 0L) listOf(firstRoot) + proof else proof
    if (path.isEmpty()) return false
    var fn = first - 1
    var sn = second - 1
    while (fn and 1L == 1L) { fn = fn shr 1; sn = sn shr 1 }
    var fr = path[0]
    var sr = path[0]
    for (c in path.drop(1)) {
      if (sn == 0L) return false
      if (fn and 1L == 1L || fn == sn) {
        fr = nodeHash(c, fr)
        sr = nodeHash(c, sr)
        if (fn and 1L == 0L) {
          while (fn and 1L == 0L && fn != 0L) { fn = fn shr 1; sn = sn shr 1 }
        }
      } else {
        sr = nodeHash(sr, c)
      }
      fn = fn shr 1; sn = sn shr 1
    }
    return sn == 0L && fr.contentEquals(firstRoot) && sr.contentEquals(secondRoot)
  }

  /** Tree head novo assinado pelo cartório E consistente com o anterior. */
  fun verifyTreeHeadExtends(
    registryKey: String,
    oldSize: Long, oldRoot: String,
    newSize: Long, newRoot: String, newTs: Long, newSig: String,
    proof: List<String>,
  ): Boolean {
    val sigOk = try {
      Crypto.verify(Crypto.unb64(registryKey), sthSignedBytes(newSize, newRoot, newTs), Crypto.unb64(newSig))
    } catch (e: IllegalArgumentException) {
      false
    }
    if (!sigOk) return false
    return try {
      verifyConsistency(oldSize, newSize, Crypto.unb64(oldRoot), Crypto.unb64(newRoot), proof.map { Crypto.unb64(it) })
    } catch (e: IllegalArgumentException) {
      false
    }
  }

  /** Certificado + prova + tree head assinado pelo cartório. */
  fun verifyCertInLog(cert: UsernameCert, registryKey: String, proof: List<String>, size: Long, rootB64: String, ts: Long, sthSig: String): Boolean {
    val sthOk = try {
      Crypto.verify(Crypto.unb64(registryKey), sthSignedBytes(size, rootB64, ts), Crypto.unb64(sthSig))
    } catch (e: IllegalArgumentException) {
      false
    }
    if (!sthOk) return false
    val leaf = leafHash(UsernameCert.signedBytes(cert.u, cert.root, cert.ts, cert.idx))
    return verifyInclusion(leaf, cert.idx, size, proof.map { Crypto.unb64(it) }, Crypto.unb64(rootB64))
  }
}
