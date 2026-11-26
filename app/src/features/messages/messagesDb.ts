import type { DeliveryState } from '../../design-system';
import { secureDb } from '../storage/secureDb';

export type ChatMessage = {
  id: string;
  direction: 'in' | 'out';
  text: string;
  at: number;
  state?: DeliveryState;
  rttMs?: number;
  error?: string;
};

type Row = {
  id: string;
  peer_root: string;
  direction: 'in' | 'out';
  text: string;
  at: number;
  state: DeliveryState | null;
  rtt_ms: number | null;
  error: string | null;
  seen: number;
};

const fromRow = (r: Row): ChatMessage => ({
  id: r.id,
  direction: r.direction,
  text: r.text,
  at: r.at,
  state: r.state ?? undefined,
  rttMs: r.rtt_ms ?? undefined,
  error: r.error ?? undefined,
});

/**
 * Carrega as últimas `limit` mensagens de cada conversa + contagem de não lidas.
 * `pendingOutbox`: ids ainda na fila de saída nativa — continuam "na fila" (o nó tenta de novo
 * sozinho). Mensagens "enviando/na fila" que NÃO estão mais lá e não tiveram confirmação viram "falhou".
 */
export async function loadRecent(
  limit = 200,
  pendingOutbox: Set<string> = new Set(),
): Promise<{ chats: Record<string, ChatMessage[]>; unread: Record<string, number> }> {
  const db = await secureDb();
  const open = await db.getAllAsync<{ id: string }>("SELECT id FROM messages WHERE state IN ('sending', 'queued')");
  for (const { id } of open) {
    if (pendingOutbox.has(id)) {
      await db.runAsync("UPDATE messages SET state = 'queued' WHERE id = ?", id);
    } else {
      await db.runAsync("UPDATE messages SET state = 'failed', error = 'sem confirmação de entrega' WHERE id = ?", id);
    }
  }
  const rows = await db.getAllAsync<Row>(
    `SELECT * FROM (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY peer_root ORDER BY at DESC) AS rn FROM messages
     ) WHERE rn <= ? ORDER BY at ASC`,
    limit,
  );
  const chats: Record<string, ChatMessage[]> = {};
  for (const r of rows) (chats[r.peer_root] ??= []).push(fromRow(r));

  const unreadRows = await db.getAllAsync<{ peer_root: string; n: number }>(
    "SELECT peer_root, count(*) AS n FROM messages WHERE direction = 'in' AND seen = 0 GROUP BY peer_root",
  );
  const unread: Record<string, number> = {};
  for (const u of unreadRows) unread[u.peer_root] = u.n;
  return { chats, unread };
}

/** Retorna false se a mensagem já existia (duplicata). */
export async function insertMessage(peerRoot: string, m: ChatMessage, seen: boolean): Promise<boolean> {
  const res = await (await secureDb()).runAsync(
    `INSERT OR IGNORE INTO messages (id, peer_root, direction, text, at, state, rtt_ms, error, seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    m.id, peerRoot, m.direction, m.text, m.at, m.state ?? null, m.rttMs ?? null, m.error ?? null, seen ? 1 : 0,
  );
  return res.changes > 0;
}

export async function updateMessageState(id: string, state: DeliveryState, extra: { rttMs?: number; error?: string } = {}) {
  await (await secureDb()).runAsync(
    'UPDATE messages SET state = ?, rtt_ms = COALESCE(?, rtt_ms), error = ? WHERE id = ?',
    state, extra.rttMs ?? null, extra.error ?? null, id,
  );
}

export async function deleteMessage(id: string) {
  await (await secureDb()).runAsync('DELETE FROM messages WHERE id = ?', id);
}

export async function markSeen(peerRoot: string) {
  await (await secureDb()).runAsync(
    "UPDATE messages SET seen = 1 WHERE peer_root = ? AND direction = 'in' AND seen = 0",
    peerRoot,
  );
}
