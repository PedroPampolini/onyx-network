package app.onyx.tor

import app.onyx.tor.identity.IdentityCard
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OnyxTorModule : Module() {
  private var node: OnyxNode? = null

  private fun requireNode(): OnyxNode {
    node?.let { return it }
    val ctx = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
    return OnyxNode(ctx) { event, body -> sendEvent(event, body) }.also { node = it }
  }

  override fun definition() = ModuleDefinition {
    Name("OnyxTor")

    Events("onStatus", "onMessage", "onDelivery", "onPeer", "onSendFailed", "onE2ee", "onLog")

    // ---------------------------------------------------------- identidade

    Function("identityStatus") {
      val n = requireNode()
      mapOf(
        "exists" to n.identity.exists(),
        "root" to n.identity.rootPublic(),
        "device" to n.identity.devicePublic(),
        "name" to n.identity.name(),
      )
    }

    /** Retorna as 24 palavras — mostrar UMA vez e não guardar no JS. */
    AsyncFunction("createIdentity") { name: String ->
      requireNode().identity.create(name)
    }

    AsyncFunction("restoreIdentity") { words: String, name: String ->
      requireNode().identity.restore(words, name)
    }

    AsyncFunction("setName") { name: String ->
      val n = requireNode()
      n.identity.setName(name)
      n.invalidateCard()
    }

    /** Apaga identidade local (só para testes/desenvolvimento). Para o nó antes. */
    AsyncFunction("wipeIdentity") {
      val n = requireNode()
      n.stop()
      n.identity.wipe()
      n.wipeE2ee()
      n.invalidateCard()
    }

    /**
     * Chave (hex, 32 bytes) do banco local cifrado com SQLCipher. Gerada uma vez e
     * guardada cifrada pelo Android Keystore. Não depende da identidade.
     */
    Function("databaseKey") {
      requireNode().databaseKey()
    }

    /** Número de segurança (60 dígitos) com o contato; null antes da primeira sessão cifrada. */
    AsyncFunction("safetyNumber") { root: String ->
      requireNode().safetyNumber(root)
    }

    AsyncFunction("myCard") {
      requireNode().myCard()
    }

    /** Valida assinatura de um cartão recebido (QR/colado). Lança erro legível se inválido. */
    AsyncFunction("parseCard") { text: String ->
      val c = IdentityCard.decodeVerified(text)
      mapOf("root" to c.root, "device" to c.device, "onion" to c.onion, "name" to c.name, "issuedAt" to c.issuedAt.toDouble())
    }

    // ------------------------------------------------------------------- nó

    Function("getState") {
      node?.snapshot() ?: mapOf("status" to "off")
    }

    AsyncFunction("start") {
      requireNode().start()
    }

    AsyncFunction("stop") {
      node?.stop()
    }

    AsyncFunction("connect") { root: String, onion: String ->
      requireNode().connect(root, onion)
    }

    AsyncFunction("send") { root: String, onion: String, text: String ->
      requireNode().send(root, onion, text)
    }

    OnDestroy {
      node?.stop()
      node = null
    }
  }
}
