package app.onyx.tor.identity

import org.json.JSONObject

/**
 * Cartão de identidade assinado pela chave RAIZ:
 *   "esta chave de aparelho, neste .onion, pertence a esta identidade".
 *
 * Formato de transporte: "onyx1:" + base64url(JSON).
 * Bytes assinados (ordem fixa, sem ambiguidade — campos são base64url/ascii):
 *   "onyx-card-v1|" root "|" device "|" onion "|" b64(nameUtf8) "|" issuedAt
 *
 * Cartões antigos podiam levar `uc` (certificado do cartório da Fase 3, removido no ADR 0021): é ignorado.
 */
data class IdentityCard(
  val root: String,
  val device: String,
  val onion: String,
  val name: String,
  val issuedAt: Long,
  val sig: String,
) {
  fun encode(): String {
    val json = JSONObject()
      .put("v", 1).put("root", root).put("device", device).put("onion", onion)
      .put("name", name).put("ts", issuedAt).put("sig", sig)
    return PREFIX + Crypto.b64(json.toString().toByteArray(Charsets.UTF_8))
  }

  companion object {
    const val PREFIX = "onyx1:"
    const val MAX_NAME = 40
    private val ONION = Regex("^[a-z2-7]{56}$")

    fun signedBytes(root: String, device: String, onion: String, name: String, issuedAt: Long): ByteArray =
      "onyx-card-v1|$root|$device|$onion|${Crypto.b64(name.toByteArray(Charsets.UTF_8))}|$issuedAt"
        .toByteArray(Charsets.US_ASCII)

    fun issue(rootPriv: ByteArray, devicePub: ByteArray, onion: String, name: String, issuedAt: Long): IdentityCard {
      val root = Crypto.b64(Crypto.publicKey(rootPriv))
      val device = Crypto.b64(devicePub)
      val clean = cleanName(name)
      val sig = Crypto.sign(rootPriv, signedBytes(root, device, onion, clean, issuedAt))
      return IdentityCard(root, device, onion, clean, issuedAt, Crypto.b64(sig))
    }

    fun cleanName(name: String): String = name.replace(Regex("[\\p{Cntrl}]"), " ").trim().take(MAX_NAME)

    /** Decodifica E verifica a assinatura. Lança IllegalArgumentException se inválido. */
    fun decodeVerified(text: String): IdentityCard {
      val trimmed = text.trim()
      require(trimmed.startsWith(PREFIX)) { "não é um cartão Onyx" }
      require(trimmed.length < 4096) { "cartão grande demais" }
      val json = try {
        JSONObject(String(Crypto.unb64(trimmed.removePrefix(PREFIX)), Charsets.UTF_8))
      } catch (e: Exception) {
        throw IllegalArgumentException("cartão corrompido")
      }
      require(json.optInt("v") == 1) { "versão de cartão não suportada" }
      val card = IdentityCard(
        root = json.getString("root"),
        device = json.getString("device"),
        onion = json.getString("onion"),
        name = json.optString("name"),
        issuedAt = json.getLong("ts"),
        sig = json.getString("sig"),
      )
      require(ONION.matches(card.onion)) { "endereço onion inválido no cartão" }
      require(card.name == cleanName(card.name)) { "nome inválido no cartão" }
      val ok = try {
        Crypto.verify(
          Crypto.unb64(card.root),
          signedBytes(card.root, card.device, card.onion, card.name, card.issuedAt),
          Crypto.unb64(card.sig),
        )
      } catch (e: IllegalArgumentException) {
        false
      }
      require(ok) { "assinatura do cartão inválida" }
      return card
    }
  }
}
