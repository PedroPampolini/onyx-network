package app.onyx.tor

import app.onyx.tor.e2ee.E2ee
import app.onyx.tor.identity.Crypto
import app.onyx.tor.identity.IdentityCard
import org.json.JSONObject
import org.signal.libsignal.protocol.message.CiphertextMessage

/**
 * Envelope depositado na mailbox (ADR 0016). O conteúdo é o MESMO ciphertext libsignal da rede direta.
 *
 *   {"v":1,"id":"<uuid>","ty":2|3,"ct":"<b64>"[,"card":"onyx1:…","sik":"<chave Signal b64>","idsig":"<b64>"]}
 *
 * Quem depositou é informado pelo supernó (`from`), mas o supernó NÃO é confiável para isso:
 *  - ty=2 (sessão existente): só decifra com a sessão de `from` — o ratchet autentica.
 *  - ty=3 (PreKey, inicia sessão): o envelope leva o cartão do remetente; exigimos
 *      cartão válido com raiz == from  →  aparelho assina a chave Signal (idsig)  →
 *      a chave Signal dentro da mensagem PreKey é a mesma.
 *    Sem isso, um supernó malicioso poderia rotular a mensagem de um atacante como vinda de outra pessoa.
 */
internal object MailboxEnvelope {
  class Opened(val id: String, val plaintext: ByteArray, val card: IdentityCard?)

  fun seal(
    e2ee: E2ee,
    peer: String,
    id: String,
    plaintext: ByteArray,
    myCard: () -> String,
    signWithDevice: (ByteArray) -> String,
  ): String {
    val (ty, ct) = e2ee.encrypt(peer, plaintext)
    val env = JSONObject().put("v", 1).put("id", id).put("ty", ty).put("ct", ct)
    if (ty == CiphertextMessage.PREKEY_TYPE) {
      val sik = e2ee.identityKeyB64
      env.put("card", myCard()).put("sik", sik).put("idsig", signWithDevice(Wire.signalIdBytes(sik)))
    }
    return env.toString()
  }

  /** Lança IllegalArgumentException (ou exceção da libsignal) se o envelope não for aceitável. */
  fun open(e2ee: E2ee, from: String, envText: String): Opened {
    val env = JSONObject(envText)
    require(env.optInt("v") == 1) { "versão de envelope não suportada" }
    val id = env.getString("id")
    require(id.isNotEmpty() && id.length <= 64) { "id inválido" }
    val ty = env.getInt("ty")
    val ct = env.getString("ct")
    var card: IdentityCard? = null
    if (ty == CiphertextMessage.PREKEY_TYPE) {
      val c = IdentityCard.decodeVerified(env.getString("card"))
      require(c.root == from) { "cartão não corresponde ao remetente informado pelo supernó" }
      val sik = env.getString("sik")
      require(Crypto.verify(Crypto.unb64(c.device), Wire.signalIdBytes(sik), Crypto.unb64(env.getString("idsig")))) {
        "chave Signal não assinada pelo aparelho do remetente"
      }
      require(e2ee.preKeyMessageIdentity(ct) == sik) { "mensagem não pertence à chave Signal declarada" }
      card = c
    } else {
      require(ty == CiphertextMessage.WHISPER_TYPE) { "tipo de mensagem desconhecido" }
    }
    return Opened(id, e2ee.decrypt(from, ty, ct), card)
  }

  /** Registro publicado no supernó para iniciar conversa: bundle + cartão + assinatura do aparelho. */
  fun keyRecord(bundle: JSONObject, myCard: String, signWithDevice: (ByteArray) -> String): String =
    JSONObject()
      .put("b", bundle)
      .put("card", myCard)
      .put("idsig", signWithDevice(Wire.signalIdBytes(bundle.getString("ik"))))
      .toString()

  /** Valida um registro de chaves baixado do supernó e devolve o bundle. */
  fun verifyKeyRecord(owner: String, record: String): JSONObject {
    val r = JSONObject(record)
    val card = IdentityCard.decodeVerified(r.getString("card"))
    require(card.root == owner) { "pacote de chaves de outra identidade" }
    val b = r.getJSONObject("b")
    require(Crypto.verify(Crypto.unb64(card.device), Wire.signalIdBytes(b.getString("ik")), Crypto.unb64(r.getString("idsig")))) {
      "pacote de chaves não assinado pelo aparelho do destinatário"
    }
    return b
  }
}
