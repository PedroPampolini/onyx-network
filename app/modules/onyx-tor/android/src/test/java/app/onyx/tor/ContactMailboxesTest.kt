package app.onyx.tor

import app.onyx.tor.e2ee.MapKv
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

/**
 * Fluxo da mailbox de amigos (ADR 0018) sem rede: as mensagens de controle passam por uma fila em
 * memória (no app elas vão cifradas pela fila durável). A = remetente, B = anfitrião, C = dono.
 */
class ContactMailboxesTest {
  private val onion = mapOf("A" to "a".repeat(56), "B" to "b".repeat(56), "C" to "c".repeat(56))
  private val hostOnionB = "h".repeat(56)
  private val wire = ArrayDeque<Triple<String, String, JSONObject>>() // de, para, corpo
  private val nodes = mutableMapOf<String, ContactMailboxes>()
  private var ids = 0

  private fun node(name: String, hostOnion: String? = null) = ContactMailboxes(
    MapKv(),
    MailboxHost(MapKv(), Files.createTempDirectory("mbx$name").toFile()),
    sendControl = { to, _, body -> wire.add(Triple(name, to, body)); "c-${++ids}" },
    cancelControl = {},
    hostOnion = { hostOnion },
    onHostingChanged = {},
    log = {},
  ).also {
    nodes[name] = it
    it.setPolicy(ContactMailboxes.Policy(hosting = false, useContacts = false, target = 3)) // padrão do app é ligado
  }

  private fun pump() {
    while (wire.isNotEmpty()) {
      val (from, to, body) = wire.removeFirst()
      nodes.getValue(to).handleControl(from, body)
    }
  }

  private fun friendsOf(vararg names: String) = names.associateWith { onion.getValue(it) }

  private fun setup(): Triple<ContactMailboxes, ContactMailboxes, ContactMailboxes> {
    val a = node("A")
    val b = node("B", hostOnionB)
    val c = node("C")
    a.setFriends(friendsOf("B", "C"))
    b.setFriends(friendsOf("A", "C"))
    c.setFriends(friendsOf("A", "B"))
    b.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = false, target = 3))
    c.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = true, target = 3))
    pump()
    return Triple(a, b, c)
  }

  @Test fun request_grant_list_deposit_fetch() {
    val (a, b, c) = setup()

    // A não é mailbox (recusou); B concedeu.
    assertEquals(listOf("B"), c.myBoxes().map { it.host })
    assertEquals(listOf("C"), b.host.boxes().map { it.owner })

    // A recebeu a lista de C com a caixa em B — sem saber que é o B (só o .onion de mailbox).
    val boxes = a.boxesOf("C")
    assertEquals(1, boxes.size)
    assertEquals(hostOnionB, boxes[0].onion)
    // B não recebe a própria caixa na lista.
    assertTrue(b.boxesOf("C").isEmpty())

    // A deposita (selado para C) e C busca.
    val pb = boxes[0]
    b.host.put(pb.box, pb.dep, "msg-1", BlobSeal.seal(pb.seal, "C", "envelope-de-A"))
    val mine = c.myBoxes()[0]
    val item = b.host.fetch(mine.box, mine.fetch, 50).first.single()
    val opened = c.sealKeys().firstNotNullOfOrNull { (friend, k) -> BlobSeal.open(k, "C", item.blob)?.let { friend to it } }
    assertEquals("A" to "envelope-de-A", opened)

    // O anfitrião B (também amigo de C) não abre o depósito de A com a chave dele.
    val sealOfB = c.sealKeys().first { it.first == "B" }.second
    assertNull(BlobSeal.open(sealOfB, "C", item.blob))
    // Selo amarrado ao dono: o mesmo blob não vale como depósito para outra pessoa.
    assertNull(BlobSeal.open(pb.seal, "D", item.blob))
  }

  @Test fun removed_friend_is_no_longer_trusted() {
    val (a, b, c) = setup()
    val pb = a.boxesOf("C")[0]
    b.host.put(pb.box, pb.dep, "msg-1", BlobSeal.seal(pb.seal, "C", "x"))
    c.setFriends(friendsOf("B")) // C removeu A
    val mine = c.myBoxes()[0]
    val item = b.host.fetch(mine.box, mine.fetch, 50).first.single()
    assertTrue(c.sealKeys().none { (_, k) -> BlobSeal.open(k, "C", item.blob) != null })
  }

  @Test fun host_dropping_owner_makes_owner_forget_the_box() {
    val (_, b, c) = setup()
    val mine = c.myBoxes()[0]
    b.setFriends(friendsOf("A")) // B removeu C: caixa apagada
    val err = assertThrows(MailboxRefused::class.java) { b.host.fetch(mine.box, mine.fetch, 10) }
    c.reportFetch(mine, err.message, refused = true)
    assertTrue(c.myBoxes().isEmpty())
  }

  @Test fun disabling_hosting_notifies_owners() {
    val (a, b, c) = setup()
    b.setPolicy(ContactMailboxes.Policy(hosting = false, useContacts = false, target = 3))
    pump()
    assertTrue(b.host.boxes().isEmpty())
    assertTrue(c.myBoxes().isEmpty())
    // C publicou lista nova (vazia) para A.
    assertTrue(a.boxesOf("C").isEmpty())
  }

  @Test fun lists_from_strangers_or_old_versions_are_ignored() {
    val (a, _, _) = setup()
    val stranger = JSONObject().put("k", "mbx-list").put("ver", 99).put("seal", "A".repeat(43))
      .put("boxes", org.json.JSONArray().put(JSONObject().put("onion", "z".repeat(56)).put("box", "x").put("dep", "y")))
    a.handleControl("D", stranger)
    assertTrue(a.boxesOf("D").isEmpty())
    val old = JSONObject().put("k", "mbx-list").put("ver", 0).put("seal", "A".repeat(43)).put("boxes", org.json.JSONArray())
    a.handleControl("C", old)
    assertEquals(1, a.boxesOf("C").size)
  }

  @Test fun owner_does_not_ask_strangers_and_respects_target() {
    val a = node("A")
    val b = node("B", hostOnionB)
    val c = node("C")
    a.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = false, target = 3))
    b.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = false, target = 3))
    a.setFriends(friendsOf("C"))
    b.setFriends(friendsOf("C"))
    c.setFriends(friendsOf("A", "B"))
    c.onPeerOpen("B") // B foi visto online por último: é o primeiro a ser pedido
    c.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = true, target = 1))
    pump()
    assertEquals(listOf("B"), c.myBoxes().map { it.host })
    // Alvo = 1: uma concessão a mais (ex.: A responde depois) é devolvida.
    c.handleControl("A", JSONObject().put("k", "mbx-grant").put("onion", "q".repeat(56)).put("box", "x").put("fetch", "f").put("dep", "d"))
    assertEquals(listOf("B"), c.myBoxes().map { it.host })
    assertEquals("mbx-drop", wire.last().third.getString("k"))
    // Um pedido de quem não é contato não gera caixa.
    b.handleControl("D", JSONObject().put("k", "mbx-req"))
    assertEquals(listOf("C"), b.host.boxes().map { it.owner })
  }

  @Test fun reciprocity_using_requires_hosting() {
    val (_, b, c) = setup()
    assertEquals(1, c.myBoxes().size)
    // C deixa de guardar: deixa de usar também, e devolve as caixas que tinha.
    c.setPolicy(ContactMailboxes.Policy(hosting = false, useContacts = true, target = 3))
    pump()
    assertEquals(false, c.policy().useContacts)
    assertTrue(c.myBoxes().isEmpty())
    assertTrue(b.host.boxes().isEmpty())
    // Um pedido sem a marca de quem guarda é recusado pelo anfitrião.
    b.handleControl("C", JSONObject().put("k", "mbx-req"))
    assertTrue(b.host.boxes().isEmpty())
    assertEquals("mbx-deny", wire.last().third.getString("k"))
  }

  @Test fun default_policy_participates() {
    val p = ContactMailboxes(MapKv(), MailboxHost(MapKv(), Files.createTempDirectory("d").toFile()),
      { _, _, _ -> "c-0" }, {}, { null }, {}, {}).policy()
    assertEquals(ContactMailboxes.Policy(hosting = true, useContacts = true, target = 3), p)
  }

  @Test fun request_before_host_address_is_answered_when_ready() {
    var hostAddr: String? = null
    val b = ContactMailboxes(
      MapKv(), MailboxHost(MapKv(), Files.createTempDirectory("mbxB2").toFile()),
      sendControl = { to, _, body -> wire.add(Triple("B", to, body)); "c-${++ids}" },
      cancelControl = {}, hostOnion = { hostAddr }, onHostingChanged = {}, log = {},
    ).also { nodes["B"] = it }
    val c = node("C")
    b.setFriends(friendsOf("C"))
    c.setFriends(friendsOf("B"))
    b.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = false, target = 3))
    c.setPolicy(ContactMailboxes.Policy(hosting = true, useContacts = true, target = 1))
    pump() // B recebeu o pedido sem endereço publicado: não responde ainda
    assertTrue(c.myBoxes().isEmpty())
    hostAddr = hostOnionB
    b.onHostReady()
    pump()
    assertEquals(listOf("B"), c.myBoxes().map { it.host })
    assertEquals(hostOnionB, c.myBoxes()[0].onion)
  }
}
