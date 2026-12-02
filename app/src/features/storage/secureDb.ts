import * as SQLite from 'expo-sqlite';

import { OnyxTor } from '../../../modules/onyx-tor';

/**
 * Banco local cifrado (SQLCipher). A chave vem do módulo nativo, guardada no
 * Android Keystore — ver docs/decisions/0012-historico-cifrado.md.
 *
 * Migrações são aditivas e numeradas por `PRAGMA user_version`.
 *
 * ATENÇÃO: nunca use `withExclusiveTransactionAsync` neste banco. Ele abre uma
 * SEGUNDA conexão, que não recebe o `PRAGMA key` e falha com
 * "file is not a database". Use `withTransactionAsync` (mesma conexão).
 */
const DB_NAME = 'onyx-secure.db';
const LEGACY_DB = 'onyx.db';

const MIGRATIONS: string[] = [
  // v1 — contatos
  `CREATE TABLE contacts (
     root TEXT PRIMARY KEY NOT NULL,
     name TEXT NOT NULL,
     onion TEXT NOT NULL,
     device TEXT NOT NULL,
     card TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'accepted',
     added_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  // v2 — mensagens 1:1
  `CREATE TABLE messages (
     id TEXT PRIMARY KEY NOT NULL,
     peer_root TEXT NOT NULL,
     direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
     text TEXT NOT NULL,
     at INTEGER NOT NULL,
     state TEXT,
     rtt_ms INTEGER,
     error TEXT,
     seen INTEGER NOT NULL DEFAULT 1
   );
   CREATE INDEX messages_by_peer ON messages (peer_root, at);`,
  // v3 — @username verificado do contato (Fase 3)
  `ALTER TABLE contacts ADD COLUMN username TEXT;`,
  // v4 — cache de buscas de @username do cartório (Fase 3). Sem uso desde o ADR 0021; a tabela fica (migrações são só de ida).
  `CREATE TABLE lookup_cache (
     username TEXT PRIMARY KEY NOT NULL,
     found INTEGER NOT NULL,
     root TEXT,
     card TEXT,
     fetched_at INTEGER NOT NULL
   );`,
  // v5 — quem eu sigo (Fase 5b). Lista LOCAL: nunca é publicada (ninguém sabe quem segue quem).
  // last_seq/last_hash: até onde o feed já leu o log do autor (Fase 5c).
  `CREATE TABLE follows (
     root TEXT PRIMARY KEY NOT NULL,
     name TEXT NOT NULL,
     tag TEXT NOT NULL,
     display TEXT NOT NULL DEFAULT '',
     photo TEXT NOT NULL DEFAULT '',
     followed_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     last_seq INTEGER NOT NULL DEFAULT 0,
     last_hash TEXT NOT NULL DEFAULT ''
   );`,
  // v6 — posts (Fase 5c): os meus (com o registro assinado, para republicar) e os de quem eu sigo (cache do feed).
  // kind 'delete' = entrada de apagamento (não aparece); deleted=1 = post apagado pelo autor (sobra a marca).
  `CREATE TABLE posts (
     author TEXT NOT NULL,
     seq INTEGER NOT NULL,
     hash TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT,
     target TEXT,
     ts INTEGER NOT NULL,
     deleted INTEGER NOT NULL DEFAULT 0,
     rec TEXT,
     published INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (author, seq)
   );
   CREATE INDEX posts_by_ts ON posts (ts);
   CREATE INDEX posts_by_hash ON posts (author, hash);`,
];

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export function secureDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = open().catch((e) => {
      dbPromise = null; // permite tentar de novo
      throw e;
    });
  }
  return dbPromise;
}

async function open(): Promise<SQLite.SQLiteDatabase> {
  if (!OnyxTor) throw new Error('Módulo nativo indisponível: banco cifrado requer o development build.');
  const key = OnyxTor.databaseKey();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Chave do banco inválida.');

  let db = await openWithKey(key);
  try {
    // Falha aqui se a chave estiver errada ou se o build não tiver SQLCipher.
    await db.getFirstAsync('SELECT count(*) FROM sqlite_master');
  } catch (e) {
    if (!isWrongKey(e)) throw e;
    // A chave do Keystore não abre este arquivo e nunca vai abrir. Caso típico: o backup automático do Android
    // devolveu o banco depois de reinstalar, mas a chave ficou presa ao Keystore do aparelho/instalação antiga.
    // O conteúdo é irrecuperável; recomeça com um banco vazio em vez de travar o app.
    console.warn('[secureDb] banco ilegível com a chave atual; recriando vazio');
    await db.closeAsync().catch(() => {});
    await SQLite.deleteDatabaseAsync(DB_NAME);
    db = await openWithKey(key);
    await db.getFirstAsync('SELECT count(*) FROM sqlite_master');
  }
  const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
  if (!cipher?.cipher_version) {
    throw new Error('Este build não tem SQLCipher; recuse gravar dados sem cifra.');
  }
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const from = row?.user_version ?? 0;
  for (let v = from; v < MIGRATIONS.length; v++) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(MIGRATIONS[v]);
      await db.execAsync(`PRAGMA user_version = ${v + 1}`);
    });
  }
  if (from === 0) await importLegacyContacts(db);
  return db;
}

async function openWithKey(key: string): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(DB_NAME);
  // Chave bruta (hex) — sem derivação PBKDF2, pois já é aleatória de 256 bits.
  await db.execAsync(`PRAGMA key = "x'${key}'";`);
  return db;
}

/** SQLITE_NOTADB (26): "file is not a database" — com SQLCipher, é chave errada. */
function isWrongKey(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /not a database|code 26\b/i.test(msg);
}

/** Copia contatos do banco antigo, que não era cifrado (Fase 1), e o apaga. */
async function importLegacyContacts(db: SQLite.SQLiteDatabase) {
  let legacy: SQLite.SQLiteDatabase | null = null;
  try {
    legacy = await SQLite.openDatabaseAsync(LEGACY_DB);
    const t = await legacy.getFirstAsync<{ n: number }>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'contacts'",
    );
    if (t?.n) {
      const cols = await legacy.getAllAsync<{ name: string }>('PRAGMA table_info(contacts)');
      const hasStatus = cols.some((c) => c.name === 'status');
      const rows = await legacy.getAllAsync<Record<string, string | number>>('SELECT * FROM contacts');
      for (const r of rows) {
        await db.runAsync(
          `INSERT OR IGNORE INTO contacts (root, name, onion, device, card, status, added_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          r.root, r.name, r.onion, r.device, r.card, hasStatus ? r.status : 'accepted', r.added_at, r.updated_at,
        );
      }
    }
    await legacy.closeAsync();
    legacy = null;
    await SQLite.deleteDatabaseAsync(LEGACY_DB);
  } catch {
    // Sem banco antigo (instalação nova) — nada a importar.
    await legacy?.closeAsync().catch(() => {});
  }
}
