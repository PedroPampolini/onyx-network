import type { DatabaseSync } from 'node:sqlite';

/**
 * Backup cifrado de cada identidade (ADR 0019 do app): contatos e preferências, cifrados no
 * aparelho com chave derivada da frase. O supernó guarda um blob opaco por raiz e só o entrega
 * a quem prova ser aquela raiz no handshake. Sabe: quem, quando e o tamanho.
 */
export const MAX_BACKUP_CHARS = 384 * 1024;
const BLOB_RE = /^obk1\.[A-Za-z0-9_-]+$/;

export class BackupError extends Error {}

export class Backups {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS backups (
        root TEXT PRIMARY KEY NOT NULL,
        blob TEXT NOT NULL,
        ts INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  /**
   * Substitui o backup de `root`. `ts` é o relógio do aparelho: um backup mais antigo que o guardado
   * é recusado (ex.: celular velho ainda ligado não apaga o que o novo gravou).
   */
  put(root: string, blob: string, ts: number, now = Date.now()): { stored: boolean } {
    if (typeof blob !== 'string' || !BLOB_RE.test(blob)) throw new BackupError('backup inválido');
    if (blob.length > MAX_BACKUP_CHARS) throw new BackupError('backup grande demais');
    if (!Number.isSafeInteger(ts) || ts <= 0) throw new BackupError('data do backup inválida');
    const cur = this.db.prepare('SELECT ts FROM backups WHERE root = ?').get(root) as { ts: number } | undefined;
    if (cur && cur.ts > ts) throw new BackupError('já existe um backup mais recente');
    this.db
      .prepare(
        `INSERT INTO backups (root, blob, ts, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(root) DO UPDATE SET blob = excluded.blob, ts = excluded.ts, updated_at = excluded.updated_at`,
      )
      .run(root, blob, ts, now);
    return { stored: true };
  }

  get(root: string): { blob: string; ts: number } | null {
    const row = this.db.prepare('SELECT blob, ts FROM backups WHERE root = ?').get(root) as { blob: string; ts: number } | undefined;
    return row ? { blob: row.blob, ts: row.ts } : null;
  }
}
