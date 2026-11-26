import type { DatabaseSync } from 'node:sqlite';

/**
 * Mailbox do supernó (ADR 0016): guarda ENVELOPES JÁ CIFRADOS (libsignal) para quem está offline.
 *
 * O supernó não lê o conteúdo. Ele sabe: quem depositou (identidade autenticada no handshake),
 * para quem, quando e o tamanho — metadados que o ADR documenta como limitação.
 *
 * Também guarda "pacotes de chaves" (bundles Signal) publicados por cada identidade, para que
 * alguém consiga INICIAR uma conversa cifrada com quem está offline.
 */
export const MAILBOX_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_ENVELOPE_CHARS = 64 * 1024;
export const MAX_PER_RECIPIENT = 500;
export const MAX_BYTES_PER_RECIPIENT = 10 * 1024 * 1024;
export const MAX_FROM_SENDER_PER_RECIPIENT = 100;
export const MAX_BUNDLES_PER_OWNER = 100;
export const MAX_BUNDLE_CHARS = 8 * 1024;
export const MAX_FETCH_CHARS = 400 * 1024;
/** Pacotes por chamada de keys.put (cada um tem ~2,5 KB por causa da chave Kyber). */
export const MAX_BUNDLES_PER_PUT = 25;
const ROOT_RE = /^[A-Za-z0-9_-]{43}$/;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export class MailboxError extends Error {}

export type Envelope = { id: string; from: string; env: string; ts: number };

export class Mailbox {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mailbox (
        to_root TEXT NOT NULL,
        id TEXT NOT NULL,
        from_root TEXT NOT NULL,
        env TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (to_root, id)
      );
      CREATE INDEX IF NOT EXISTS mailbox_expiry ON mailbox (expires_at);
      CREATE TABLE IF NOT EXISTS key_bundles (
        owner_root TEXT NOT NULL,
        kid INTEGER NOT NULL,
        bundle TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_root, kid)
      );
      CREATE TABLE IF NOT EXISTS key_fallback (
        owner_root TEXT PRIMARY KEY NOT NULL,
        bundle TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  /** Deposita um envelope para `to`. Idempotente por (to, id). */
  put(from: string, to: string, id: string, env: string, now = Date.now()): { stored: boolean } {
    if (!ROOT_RE.test(to)) throw new MailboxError('destinatário inválido');
    if (!ID_RE.test(id)) throw new MailboxError('id inválido');
    if (typeof env !== 'string' || env.length === 0 || env.length > MAX_ENVELOPE_CHARS) throw new MailboxError('envelope inválido ou grande demais');
    if (from === to) throw new MailboxError('não é possível depositar para si mesmo');

    const exists = this.db.prepare('SELECT 1 FROM mailbox WHERE to_root = ? AND id = ?').get(to, id);
    if (exists) return { stored: true };

    const usage = this.db.prepare('SELECT count(*) AS n, coalesce(sum(size), 0) AS bytes FROM mailbox WHERE to_root = ? AND expires_at > ?').get(to, now) as {
      n: number;
      bytes: number;
    };
    if (usage.n >= MAX_PER_RECIPIENT || usage.bytes + env.length > MAX_BYTES_PER_RECIPIENT) throw new MailboxError('a caixa do destinatário está cheia');
    const fromSender = this.db.prepare('SELECT count(*) AS n FROM mailbox WHERE to_root = ? AND from_root = ? AND expires_at > ?').get(to, from, now) as {
      n: number;
    };
    if (fromSender.n >= MAX_FROM_SENDER_PER_RECIPIENT) throw new MailboxError('limite de mensagens pendentes para esse destinatário');

    this.db
      .prepare('INSERT INTO mailbox (to_root, id, from_root, env, size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(to, id, from, env, env.length, now, now + MAILBOX_TTL_MS);
    return { stored: true };
  }

  /** Envelopes pendentes para `owner` (mais antigos primeiro). */
  fetch(owner: string, limit = 50, now = Date.now()): Envelope[] {
    const n = Math.max(1, Math.min(100, Math.floor(limit) || 50));
    const rows = this.db
      .prepare('SELECT id, from_root, env, created_at FROM mailbox WHERE to_root = ? AND expires_at > ? ORDER BY created_at LIMIT ?')
      .all(owner, now, n) as { id: string; from_root: string; env: string; created_at: number }[];
    // A resposta precisa caber num frame: corta em ~400 KB (o resto vem na próxima busca).
    const out: Envelope[] = [];
    let bytes = 0;
    for (const r of rows) {
      bytes += r.env.length + 200;
      if (out.length > 0 && bytes > MAX_FETCH_CHARS) break;
      out.push({ id: r.id, from: r.from_root, env: r.env, ts: r.created_at });
    }
    return out;
  }

  /** Remove envelopes já recebidos — só o dono da caixa pode. */
  ack(owner: string, ids: string[]): { removed: number } {
    let removed = 0;
    const stmt = this.db.prepare('DELETE FROM mailbox WHERE to_root = ? AND id = ?');
    for (const id of ids.slice(0, 200)) {
      if (typeof id === 'string' && ID_RE.test(id)) removed += Number(stmt.run(owner, id).changes);
    }
    return { removed };
  }

  pendingCount(owner: string, now = Date.now()): number {
    return (this.db.prepare('SELECT count(*) AS n FROM mailbox WHERE to_root = ? AND expires_at > ?').get(owner, now) as { n: number }).n;
  }

  // ------------------------------------------------------------- pacotes de chaves

  /**
   * Publica pacotes de chaves (cada um com uma prekey de uso único diferente) e um pacote
   * de reserva sem prekey de uso único (usado quando os outros acabam).
   * O supernó não verifica as assinaturas internas — quem baixa verifica (ADR 0016).
   */
  putKeys(owner: string, bundles: { kid: number; bundle: string }[], fallback: string | null, now = Date.now()) {
    if (!Array.isArray(bundles) || bundles.length > MAX_BUNDLES_PER_PUT) throw new MailboxError('pacotes inválidos');
    this.db.exec('BEGIN');
    try {
      const ins = this.db.prepare(
        'INSERT INTO key_bundles (owner_root, kid, bundle, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(owner_root, kid) DO NOTHING',
      );
      for (const b of bundles) {
        if (!Number.isSafeInteger(b.kid) || typeof b.bundle !== 'string' || b.bundle.length > MAX_BUNDLE_CHARS) throw new MailboxError('pacote inválido');
        ins.run(owner, b.kid, b.bundle, now);
      }
      if (fallback !== null) {
        if (typeof fallback !== 'string' || fallback.length > MAX_BUNDLE_CHARS) throw new MailboxError('pacote de reserva inválido');
        this.db
          .prepare(
            `INSERT INTO key_fallback (owner_root, bundle, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(owner_root) DO UPDATE SET bundle = excluded.bundle, updated_at = excluded.updated_at`,
          )
          .run(owner, fallback, now);
      }
      // Limite total por identidade (descarta os mais antigos).
      this.db
        .prepare(
          `DELETE FROM key_bundles WHERE owner_root = ? AND kid NOT IN (
             SELECT kid FROM key_bundles WHERE owner_root = ? ORDER BY created_at DESC, kid DESC LIMIT ?)`,
        )
        .run(owner, owner, MAX_BUNDLES_PER_OWNER);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e instanceof MailboxError ? e : new MailboxError(`falha ao guardar chaves: ${(e as Error).message}`);
    }
    return { count: this.keyCount(owner) };
  }

  /** Entrega UM pacote (e o remove — uso único); sem pacotes, devolve o de reserva. */
  takeKeys(owner: string): { bundle: string; oneTime: boolean } | null {
    if (!ROOT_RE.test(owner)) throw new MailboxError('identidade inválida');
    const row = this.db.prepare('SELECT kid, bundle FROM key_bundles WHERE owner_root = ? ORDER BY created_at, kid LIMIT 1').get(owner) as
      | { kid: number; bundle: string }
      | undefined;
    if (row) {
      this.db.prepare('DELETE FROM key_bundles WHERE owner_root = ? AND kid = ?').run(owner, row.kid);
      return { bundle: row.bundle, oneTime: true };
    }
    const fb = this.db.prepare('SELECT bundle FROM key_fallback WHERE owner_root = ?').get(owner) as { bundle: string } | undefined;
    return fb ? { bundle: fb.bundle, oneTime: false } : null;
  }

  keyCount(owner: string): number {
    return (this.db.prepare('SELECT count(*) AS n FROM key_bundles WHERE owner_root = ?').get(owner) as { n: number }).n;
  }

  /** Apaga envelopes vencidos. */
  purgeExpired(now = Date.now()): number {
    return Number(this.db.prepare('DELETE FROM mailbox WHERE expires_at <= ?').run(now).changes);
  }
}
