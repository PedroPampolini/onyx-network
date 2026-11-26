package app.onyx.tor

import app.onyx.tor.e2ee.KvStore
import app.onyx.tor.identity.Crypto
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Filas duráveis do nó (ADR 0017), guardadas cifradas pelo Keystore (KeyVault "onyx_queue").
 *
 * SAÍDA: toda mensagem fica aqui até ser ENTREGUE (ack direto) ou GUARDADA numa mailbox. Enquanto
 * isso, novas tentativas automáticas (a cada 2 min e em eventos: peer conectou, supernó voltou, nó
 * pronto). Validade de 14 dias; depois disso, "falhou".
 *
 * ENTRADA: mensagem recebida fica aqui até o JS confirmar que gravou no banco (ackInbound) — se o
 * app morrer no meio, ela é reentregue na próxima abertura.
 */
internal class DurableQueue(private val kv: KvStore) {
  data class Out(val id: String, val root: String, val onion: String, val body: ByteArray, val createdAt: Long)

  fun putOut(o: Out) = kv.put(
    OUT + o.id,
    JSONObject().put("id", o.id).put("root", o.root).put("onion", o.onion)
      .put("body", Crypto.b64(o.body)).put("at", o.createdAt).toString(),
  )

  fun removeOut(id: String) = kv.remove(OUT + id)

  fun getOut(id: String): Out? = kv.get(OUT + id)?.let(::parseOut)

  fun allOut(): List<Out> = kv.keys(OUT).mapNotNull { k -> kv.get(k)?.let(::parseOut) }.sortedBy { it.createdAt }

  fun updateOnion(root: String, onion: String) {
    allOut().filter { it.root == root && it.onion != onion }.forEach { putOut(it.copy(onion = onion)) }
  }

  private fun parseOut(s: String): Out? = try {
    val j = JSONObject(s)
    Out(j.getString("id"), j.getString("root"), j.getString("onion"), Crypto.unb64(j.getString("body")), j.getLong("at"))
  } catch (e: Exception) {
    null
  }

  fun putIn(id: String, record: Map<String, Any?>) = kv.put(IN + id, JSONObject(record).toString())

  fun removeIn(id: String) = kv.remove(IN + id)

  fun allIn(): List<Map<String, Any?>> = kv.keys(IN).mapNotNull { k ->
    kv.get(k)?.let { s ->
      try {
        val j = JSONObject(s)
        j.keys().asSequence().associateWith { key -> j.get(key).let { if (it == JSONObject.NULL) null else it } }
      } catch (e: Exception) {
        null
      }
    }
  }

  private companion object {
    const val OUT = "out."
    const val IN = "in."
  }
}

/**
 * Agenda as novas tentativas da fila de saída. Uma tentativa = entregar pelo PeerHub (que usa a
 * conexão direta se houver, ou cai para a mailbox via onUndeliverable).
 */
internal class OutboxScheduler(
  private val queue: DurableQueue,
  private val hub: () -> PeerHub?,
  private val events: PeerEvents,
) {
  private val exec = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "onyx-outbox") }
  private var periodic: ScheduledFuture<*>? = null
  /** id -> quando a última tentativa começou (evita reenviar o que ainda está em andamento). */
  private val attemptAt = ConcurrentHashMap<String, Long>()

  fun start() {
    periodic = exec.scheduleWithFixedDelay({ retry(force = false, onlyRoot = null) }, 15, RETRY_EVERY_S, TimeUnit.SECONDS)
  }

  fun stop() {
    periodic?.cancel(false)
    exec.shutdownNow()
  }

  /** Nova mensagem: grava na fila ANTES de tentar (sobrevive a o app fechar). */
  fun enqueue(o: DurableQueue.Out) {
    queue.putOut(o)
    exec.execute { attempt(o) }
  }

  fun done(id: String) {
    queue.removeOut(id)
    attemptAt.remove(id)
  }

  /** Tentativa terminou sem entregar nem guardar: libera para a próxima rodada. */
  fun released(id: String) {
    attemptAt.remove(id)
  }

  fun retrySoon(root: String? = null) = exec.execute { retry(force = true, onlyRoot = root) }

  private fun retry(force: Boolean, onlyRoot: String?) {
    try {
      val now = System.currentTimeMillis()
      for (o in queue.allOut()) {
        if (onlyRoot != null && o.root != onlyRoot) continue
        if (now - o.createdAt > TTL_MS) {
          done(o.id)
          events.onSendFailed(o.root, listOf(o.id), "expirou sem entrega (14 dias)")
          continue
        }
        val last = attemptAt[o.id]
        if (last != null && now - last < (if (force) MIN_GAP_FORCED_MS else MIN_GAP_MS)) continue
        attempt(o)
      }
    } catch (e: Exception) {
      events.log("fila de saída: ${e.message}")
    }
  }

  private fun attempt(o: DurableQueue.Out) {
    val h = hub() ?: return // nó ainda não está pronto: fica na fila
    attemptAt[o.id] = System.currentTimeMillis()
    h.sendExisting(o.root, o.onion, o.id, o.body)
  }

  companion object {
    const val RETRY_EVERY_S = 120L
    const val TTL_MS = 14L * 24 * 60 * 60 * 1000
    /** Tentativa em andamento pode levar ~2,5 min (3 conexões de até 45 s + mailbox). */
    const val MIN_GAP_MS = 150_000L
    const val MIN_GAP_FORCED_MS = 20_000L
  }
}
