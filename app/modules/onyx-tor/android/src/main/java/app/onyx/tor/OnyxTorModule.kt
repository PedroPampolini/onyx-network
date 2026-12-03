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

    Events("onStatus", "onMessage", "onDelivery", "onPeer", "onSendFailed", "onStored", "onQueued", "onE2ee", "onFrame", "onLog", "onTagProgress")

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
      n.wipeQueues()
      n.wipeMailboxes()
      n.invalidateCard()
    }

    // ---------------------------------------------------------- rede de supernós (ADR 0020)

    Function("netSetSeeds") { seeds: List<String> -> requireNode().setNetSeeds(seeds) }

    Function("netStatus") { requireNode().netStatus() }

    /** Grava o backup (já cifrado por sealBackup) nos K supernós responsáveis. */
    AsyncFunction("netBackupPut") { blob: String, ts: Double -> requireNode().netBackupPut(blob, ts.toLong()) }

    /** Backup mais novo na rede; null = nenhum. */
    AsyncFunction("netBackupGet") { requireNode().netBackupGet() }

    // 5a — perfil público e nome#tag (ADR 0021)
    Function("myTag") { name: String -> requireNode().myTag(name) }
    /** Prova de trabalho da tag do nome de usuário (uma por nome). Progresso em onTagProgress. */
    AsyncFunction("mineTag") { name: String -> requireNode().mineTag(name) }
    Function("cancelMineTag") { requireNode().cancelMineTag() }
    Function("myProfile") { requireNode().myProfile() }
    AsyncFunction("publishProfile") { name: String, display: String, bio: String, photo: String, photoData: String?, photoMime: String? ->
      requireNode().publishProfile(name, display, bio, photo, photoData, photoMime)
    }
    AsyncFunction("getProfile") { author: String -> requireNode().getProfile(author) }
    AsyncFunction("searchName") { name: String -> requireNode().searchName(name) }
    AsyncFunction("getCard") { author: String -> requireNode().getCard(author) }
    AsyncFunction("getBlob") { hash: String -> requireNode().getBlob(hash) }

    // 5c — posts (log encadeado do autor) e feed
    AsyncFunction("postPublish") { text: String -> requireNode().publishPost(text) }
    AsyncFunction("postDelete") { target: String -> requireNode().deletePost(target) }
    AsyncFunction("entrySign") { kind: String, text: String?, to: String?, toAuthor: String? -> requireNode().signEntry(kind, text, to, toAuthor) }
    AsyncFunction("logRepublish") { entries: List<String> -> requireNode().republishLog(entries) }
    // 5d — interações
    AsyncFunction("postReply") { text: String, to: String, toAuthor: String -> requireNode().reply(text, to, toAuthor) }
    AsyncFunction("postLike") { to: String, toAuthor: String -> requireNode().like(to, toAuthor) }
    AsyncFunction("undoInteraction") { kind: String, seq: Double, hash: String, to: String, toAuthor: String ->
      requireNode().undoInteraction(kind, seq.toLong(), hash, to, toAuthor)
    }
    AsyncFunction("getRefs") { to: String -> requireNode().getRefs(to) }
    AsyncFunction("logRead") { author: String, fromSeq: Double, knownHash: String, max: Int ->
      requireNode().readLog(author, fromSeq.toLong(), knownHash, max)
    }

    /** Backup cifrado com chave derivada da frase (ADR 0019): só quem tem a frase abre. */
    AsyncFunction("sealBackup") { plain: String ->
      requireNode().identity.sealBackup(plain)
    }

    /** null = backup de outra identidade ou adulterado. */
    AsyncFunction("openBackup") { blob: String ->
      requireNode().identity.openBackup(blob)
    }

    /** Contato com .onion novo: a fila de saída passa a usar o endereço novo. */
    Function("updatePeerOnion") { root: String, onion: String ->
      requireNode().updatePeerOnion(root, onion)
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
      mapOf(
        "root" to c.root, "device" to c.device, "onion" to c.onion, "name" to c.name, "issuedAt" to c.issuedAt.toDouble(),
      )
    }

    /** Supernó (app.json → extra.supernode): chave da identidade dele + .onion. Liga a mailbox (ADR 0016). */
    Function("setSupernode") { onion: String?, key: String? ->
      val n = requireNode()
      n.registryKey = key?.takeIf { it.isNotBlank() }
      n.supernodeOnion = onion?.let { Wire.normalizeOnion(it) }
    }

    /** Ids ainda na fila de saída (para reconciliar estados ao abrir o app). */
    Function("outboxIds") {
      requireNode().outboxIds()
    }

    /** Mensagens recebidas que o app ainda não confirmou ter gravado no banco. */
    Function("pendingInbound") {
      requireNode().pendingInbound()
    }

    /** O app gravou essas mensagens no banco: podem sair da fila de entrada. */
    Function("ackInbound") { ids: List<String> ->
      node?.ackInbound(ids)
    }

    /** Mailbox de amigos (ADR 0018): ser mailbox, usar amigos como mailbox e quantos (1–5). */
    Function("setMailboxPolicy") { hosting: Boolean, useContacts: Boolean, target: Int ->
      requireNode().setMailboxPolicy(hosting, useContacts, target)
    }

    /** Contatos aceitos (raiz -> .onion). Bloqueados e pedidos ficam de fora. */
    Function("setMailboxFriends") { friends: Map<String, String> ->
      requireNode().setMailboxFriends(friends)
    }

    Function("mailboxStatus") {
      requireNode().mailboxStatus()
    }

    /** Busca mensagens guardadas na mailbox agora. */
    Function("fetchMailbox") {
      node?.fetchMailbox()
    }

    /** Frame cru (sem E2EE) pela sessão autenticada — RPC com o supernó. */
    AsyncFunction("sendFrame") { root: String, onion: String, frame: String ->
      requireNode().sendFrame(root, onion, frame)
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
