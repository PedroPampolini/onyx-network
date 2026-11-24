import * as SQLite from 'expo-sqlite';

/**
 * Contatos conhecidos (Fase 1: adicionados por QR/cartão; Fase 3: via @username).
 * Identificados pela chave RAIZ; onion/device mudam quando a pessoa troca de aparelho.
 *
 * status:
 *  - accepted: adicionado por você (QR/cartão) ou pedido aceito
 *  - request:  alguém autenticado te escreveu sem estar nos seus contatos (ADR 0006)
 *  - blocked:  mensagens dessa identidade são ignoradas
 */
export type ContactStatus = 'accepted' | 'request' | 'blocked';

export type Contact = {
  root: string;
  name: string;
  onion: string;
  /** Vazio quando o contato veio de um pedido (só temos o que o handshake provou). */
  device: string;
  card: string;
  status: ContactStatus;
  addedAt: number;
  updatedAt: number;
};

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

const MIGRATIONS: string[] = [
  // v1
  `CREATE TABLE IF NOT EXISTS contacts (
     root TEXT PRIMARY KEY NOT NULL,
     name TEXT NOT NULL,
     onion TEXT NOT NULL,
     device TEXT NOT NULL,
     card TEXT NOT NULL,
     added_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  // v2
  `ALTER TABLE contacts ADD COLUMN status TEXT NOT NULL DEFAULT 'accepted';`,
];

function db() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const d = await SQLite.openDatabaseAsync('onyx.db');
      await d.execAsync('PRAGMA journal_mode = WAL;');
      const row = await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
      let version = row?.user_version ?? 0;
      // Bancos criados no build anterior já têm a tabela v1 sem user_version.
      if (version === 0) {
        const t = await d.getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='contacts'");
        if (t?.n) version = 1;
      }
      for (let v = version; v < MIGRATIONS.length; v++) {
        await d.execAsync(MIGRATIONS[v]);
        await d.execAsync(`PRAGMA user_version = ${v + 1}`);
      }
      return d;
    })();
  }
  return dbPromise;
}

type Row = {
  root: string;
  name: string;
  onion: string;
  device: string;
  card: string;
  status: ContactStatus;
  added_at: number;
  updated_at: number;
};

const fromRow = (r: Row): Contact => ({
  root: r.root,
  name: r.name,
  onion: r.onion,
  device: r.device,
  card: r.card,
  status: r.status,
  addedAt: r.added_at,
  updatedAt: r.updated_at,
});

export async function listContacts(): Promise<Contact[]> {
  const rows = await (await db()).getAllAsync<Row>('SELECT * FROM contacts ORDER BY name COLLATE NOCASE');
  return rows.map(fromRow);
}

/** Insere ou atualiza (mesma raiz = mesma pessoa; onion/device/nome/status podem mudar). */
export async function upsertContact(c: Omit<Contact, 'addedAt' | 'updatedAt'>): Promise<void> {
  const now = Date.now();
  await (await db()).runAsync(
    `INSERT INTO contacts (root, name, onion, device, card, status, added_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(root) DO UPDATE SET name = excluded.name, onion = excluded.onion,
       device = excluded.device, card = excluded.card, status = excluded.status, updated_at = excluded.updated_at`,
    c.root, c.name, c.onion, c.device, c.card, c.status, now, now,
  );
}

export async function setContactStatus(root: string, status: ContactStatus): Promise<void> {
  await (await db()).runAsync('UPDATE contacts SET status = ?, updated_at = ? WHERE root = ?', status, Date.now(), root);
}

export async function deleteContact(root: string): Promise<void> {
  await (await db()).runAsync('DELETE FROM contacts WHERE root = ?', root);
}

export async function clearContacts(): Promise<void> {
  await (await db()).runAsync('DELETE FROM contacts');
}
