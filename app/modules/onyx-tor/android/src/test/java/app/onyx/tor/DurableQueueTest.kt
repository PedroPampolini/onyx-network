package app.onyx.tor

import app.onyx.tor.e2ee.MapKv
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DurableQueueTest {
  private val onionA = "a".repeat(56)
  private val onionB = "b".repeat(56)

  @Test fun outbox_survives_restart_in_order() {
    val kv = MapKv()
    val q = DurableQueue(kv)
    q.putOut(DurableQueue.Out("id-2", "root1", onionA, "segunda".toByteArray(), 2000))
    q.putOut(DurableQueue.Out("id-1", "root1", onionA, "primeira".toByteArray(), 1000))

    val reopened = DurableQueue(kv) // "reinício do app": mesmo armazenamento
    val all = reopened.allOut()
    assertEquals(listOf("id-1", "id-2"), all.map { it.id })
    assertArrayEquals("primeira".toByteArray(), all[0].body)

    reopened.removeOut("id-1")
    assertNull(reopened.getOut("id-1"))
    assertEquals(1, reopened.allOut().size)
  }

  @Test fun onion_is_updated_when_contact_moves() {
    val q = DurableQueue(MapKv())
    q.putOut(DurableQueue.Out("id-1", "root1", onionA, byteArrayOf(1), 1))
    q.putOut(DurableQueue.Out("id-2", "root2", onionA, byteArrayOf(2), 2))
    q.updateOnion("root1", onionB)
    assertEquals(onionB, q.getOut("id-1")!!.onion)
    assertEquals(onionA, q.getOut("id-2")!!.onion)
  }

  @Test fun inbox_keeps_messages_until_acked() {
    val q = DurableQueue(MapKv())
    q.putIn("m-1", mapOf("id" to "m-1", "root" to "r", "text" to "oi", "username" to null, "sentAt" to 5.0))
    val pending = q.allIn()
    assertEquals(1, pending.size)
    assertEquals("oi", pending[0]["text"])
    assertTrue(pending[0].containsKey("username") || pending[0]["username"] == null)
    q.removeIn("m-1")
    assertTrue(q.allIn().isEmpty())
  }
}
