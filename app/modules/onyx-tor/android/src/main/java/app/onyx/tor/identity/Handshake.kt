package app.onyx.tor.identity

/**
 * Autenticação mútua por desafio-resposta com assinaturas Ed25519 das chaves
 * de APARELHO (certificadas pela raiz via IdentityCard).
 *
 *   I -> R  hello   {card_I, nonce_I}
 *   R -> I  welcome {card_R, nonce_R, sig_R(resp-transcript)}
 *   I -> R  auth    {sig_I(init-transcript)}
 *
 * Transcrições incluem os dois nonces (anti-replay) e os dois .onion
 * (impede reaproveitar a prova em outra conexão/relay). O iniciador também
 * confere que card_R.onion é o endereço que ele discou — o Tor já garante que
 * só o dono da chave daquele .onion responde.
 *
 * Isto autentica o canal; o conteúdo ainda não tem E2EE (Fase 2, libsignal).
 */
object Handshake {
  const val NONCE_BYTES = 32

  fun transcript(role: String, nonceI: String, nonceR: String, onionR: String, onionI: String): ByteArray =
    "onyx-hs-v1|$role|$nonceI|$nonceR|$onionR|$onionI".toByteArray(Charsets.US_ASCII)

  fun respTranscript(nonceI: String, nonceR: String, onionR: String, onionI: String) =
    transcript("resp", nonceI, nonceR, onionR, onionI)

  fun initTranscript(nonceI: String, nonceR: String, onionR: String, onionI: String) =
    transcript("init", nonceI, nonceR, onionR, onionI)

  fun verifyDeviceSig(card: IdentityCard, message: ByteArray, sigB64: String): Boolean = try {
    Crypto.verify(Crypto.unb64(card.device), message, Crypto.unb64(sigB64))
  } catch (e: IllegalArgumentException) {
    false
  }
}
