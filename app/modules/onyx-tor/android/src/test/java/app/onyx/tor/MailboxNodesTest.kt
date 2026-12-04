package app.onyx.tor

import app.onyx.tor.e2ee.MapKv
import app.onyx.tor.net.NetRecords
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Onde fica a mailbox (ADR 0023): os K da rede para H("mbox:" + raiz), com cache e histórico da própria caixa. */
class MailboxNodesTest {
  private fun node(c: Char) = SupernodeLink.Node(c.toString().repeat(56), "raiz-$c", "Supernó $c")
  private val me = "minha-raiz"

  @Test fun looks_up_the_mbox_key_of_the_root_and_caches_it() {
    val keys = mutableListOf<ByteArray>()
    var t = 0L
    val nodes = MailboxNodes({ k -> keys += k; listOf(node('a'), node('b')) }, MapKv()) { t }

    assertEquals(listOf("raiz-a", "raiz-b"), nodes.of("dest").map { it.root })
    assertArrayEquals(NetRecords.dhtKey("mbox:dest"), keys.single())

    t += MailboxNodes.CACHE_MS - 1
    nodes.of("dest")
    assertEquals("dentro dos 10 min, sem nova busca", 1, keys.size)

    t += 2
    nodes.of("dest")
    assertEquals("cache venceu: busca de novo", 2, keys.size)

    nodes.forget("dest")
    nodes.of("dest")
    assertEquals("esquecido: busca de novo", 3, keys.size)
  }

  @Test fun no_supernode_answering_is_an_error_not_an_empty_mailbox() {
    val nodes = MailboxNodes({ emptyList() }, MapKv())
    try {
      nodes.of("dest")
      fail("deveria lançar")
    } catch (e: IllegalStateException) {
      assertTrue(e.message!!.contains("nenhum supernó"))
    }
    try {
      nodes.mine(me)
      fail("deveria lançar")
    } catch (_: IllegalStateException) {
    }
  }

  @Test fun my_mailbox_keeps_fetching_from_recent_responsibles_after_the_neighborhood_changes() {
    val kv = MapKv()
    var t = 1_000_000L
    var current = listOf(node('a'), node('b'), node('c'))
    val nodes = MailboxNodes({ current }, kv) { t }
    assertEquals(setOf("raiz-a", "raiz-b", "raiz-c"), nodes.mine(me).map { it.root }.toSet())

    // Entrou um supernó mais próximo (d): "c" deixou de ser responsável, mas ainda pode ter envelopes guardados.
    current = listOf(node('a'), node('b'), node('d'))
    nodes.forget(me)
    t += 3600_000
    assertEquals(setOf("raiz-a", "raiz-b", "raiz-c", "raiz-d"), nodes.mine(me).map { it.root }.toSet())

    // Mais de 15 dias sem ser responsável: os envelopes (14 dias) já venceram — sai do histórico.
    t += MailboxNodes.KEEP_MS + 1
    nodes.forget(me)
    assertEquals(setOf("raiz-a", "raiz-b", "raiz-d"), nodes.mine(me).map { it.root }.toSet())
  }

  @Test fun history_survives_a_restart_and_is_per_identity_and_wiped() {
    val kv = MapKv()
    MailboxNodes({ listOf(node('a')) }, kv).mine(me)

    // "Reinício do app": rede ainda fora do ar, mas a caixa antiga continua conhecida.
    val after = MailboxNodes({ emptyList() }, kv)
    assertEquals(listOf("raiz-a"), after.mine(me).map { it.root })
    assertEquals("aaaa", after.mine(me).single().onion.take(4))

    // Outra identidade no mesmo aparelho não herda o histórico.
    try {
      after.mine("outra-raiz")
      fail("deveria lançar")
    } catch (_: IllegalStateException) {
    }

    after.wipe()
    try {
      MailboxNodes({ emptyList() }, kv).mine(me)
      fail("histórico deveria ter sido apagado")
    } catch (_: IllegalStateException) {
    }
  }

  @Test fun stored_detail_text() {
    assertEquals("em 3 supernós", MailboxService.storedDetail(3, 0))
    assertEquals("em 1 supernó", MailboxService.storedDetail(1, 0))
    assertEquals("em 2 supernós + 1 amigo", MailboxService.storedDetail(2, 1))
    assertEquals("em 2 amigos", MailboxService.storedDetail(0, 2))
  }
}
