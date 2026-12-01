package app.onyx.tor

import app.onyx.tor.e2ee.MapKv
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

class MailboxHostTest {
  private var clock = 1_000_000L
  private val host = MailboxHost(MapKv(), Files.createTempDirectory("mbxhost").toFile()) { clock }

  @Test fun put_fetch_ack_roundtrip() {
    val g = host.grant("rootC")!!
    host.put(g.box, g.dep, "m-1", "blob-1")
    host.put(g.box, g.dep, "m-2", "blob-2")
    host.put(g.box, g.dep, "m-1", "blob-1") // idempotente
    val (items, more) = host.fetch(g.box, g.fetch, 50)
    assertEquals(listOf("m-1", "m-2"), items.map { it.id })
    assertFalse(more)
    assertEquals(2, host.ack(g.box, g.fetch, listOf("m-1", "m-2")))
    assertTrue(host.fetch(g.box, g.fetch, 50).first.isEmpty())
  }

  @Test fun wrong_secrets_and_unknown_box_are_refused() {
    val g = host.grant("rootC")!!
    val other = host.grant("rootD")!!
    assertEquals(MailboxHost.BAD_TOKEN, assertThrows(MailboxRefused::class.java) { host.put(g.box, other.dep, "x", "b") }.message)
    // O token de depósito não serve para buscar.
    assertEquals(MailboxHost.BAD_TOKEN, assertThrows(MailboxRefused::class.java) { host.fetch(g.box, g.dep, 10) }.message)
    assertEquals(MailboxHost.UNKNOWN_BOX, assertThrows(MailboxRefused::class.java) { host.put("AAAAAAAAAAAAAAAAAAAAAA", g.dep, "x", "b") }.message)
    assertThrows(MailboxRefused::class.java) { host.put(g.box, g.dep, "../fora", "b") }
  }

  @Test fun regrant_rotates_secrets_but_keeps_box() {
    val g1 = host.grant("rootC")!!
    host.put(g1.box, g1.dep, "m-1", "b")
    val g2 = host.grant("rootC")!!
    assertEquals(g1.box, g2.box)
    assertThrows(MailboxRefused::class.java) { host.put(g1.box, g1.dep, "m-2", "b") }
    assertEquals(1, host.fetch(g2.box, g2.fetch, 10).first.size)
  }

  @Test fun quotas_and_box_limit() {
    val g = host.grant("rootC")!!
    repeat(MailboxHost.MAX_ITEMS_PER_BOX) { host.put(g.box, g.dep, "m-$it", "b") }
    assertEquals("caixa cheia", assertThrows(MailboxRefused::class.java) { host.put(g.box, g.dep, "extra", "b") }.message)
    assertThrows(MailboxRefused::class.java) { host.put(g.box, g.dep, "big", "x".repeat(MailboxHost.MAX_BLOB_CHARS + 1)) }
    for (i in 1 until MailboxHost.MAX_BOXES) assertNotNull(host.grant("owner$i"))
    assertNull(host.grant("um-a-mais"))
  }

  @Test fun fetch_pages_and_ttl_cleanup() {
    val g = host.grant("rootC")!!
    repeat(5) { host.put(g.box, g.dep, "m-$it", "b") }
    val (page, more) = host.fetch(g.box, g.fetch, 2)
    assertEquals(2, page.size)
    assertTrue(more)
    clock += MailboxHost.TTL_MS + 1
    host.put(g.box, g.dep, "novo", "b")
    assertEquals(5, host.cleanup())
    assertEquals(listOf("novo"), host.fetch(g.box, g.fetch, 50).first.map { it.id })
  }

  @Test fun revoke_removes_non_friends() {
    host.grant("rootC")
    host.grant("rootD")
    val removed = host.revokeAllExcept(setOf("rootC"))
    assertEquals(listOf("rootD"), removed.map { it.owner })
    assertEquals(listOf("rootC"), host.boxes().map { it.owner })
  }
}
