import type { DatabaseSync } from 'node:sqlite';

import type { Rec, RecInfo } from './records.ts';

/** Item resumido usado na sincronização entre supernós. */
export type SyncItem = { id: string; type: string; author: string; slot: string; ver: number };

export type PutResult = { stored: boolean; reason?: string };

/** O que sobra de uma entrada apagada pelo autor: posição, hash e o elo para a anterior. */
export type DeletedMark = { seq: number; hash: string; prev: string; deleted: true };

/** Cota por autor em cada supernó (o celular do autor guarda a cópia completa e republica). */
export const DEFAULT_QUOTA_BYTES = 20 * 1024 * 1024;
/** Índice de nomes: no máximo esta quantidade de contas por nome em cada supernó (antispam). */
export const MAX_PER_NAME = 1000;
/** Interações (respostas + curtidas) guardadas por post em cada supernó (antispam). */
export const MAX_REFS_PER_POST = 5000;

const itemId = (type: string, author: string, slot: string) => `${type}|${author}|${slot}`;

/**
 * Registros do DHT guardados por este supernó.
 * Só dados públicos assinados (head/entry) ou cifrados pelo aparelho (backup).
 */
export class RecordStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly quotaBytes = DEFAULT_QUOTA_BYTES,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS dht_records (
        type TEXT NOT NULL,
        author TEXT NOT NULL,
        slot TEXT NOT NULL,
        dkey TEXT NOT NULL,
        ver INTEGER NOT NULL,
        hash TEXT NOT NULL,
        target TEXT,
        rec TEXT,
        bytes INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        stored_at INTEGER NOT NULL,
        unresp_since INTEGER,
        PRIMARY KEY (type, author, slot)
      );
      CREATE INDEX IF NOT EXISTS dht_records_dkey ON dht_records(dkey);
      CREATE INDEX IF NOT EXISTS dht_records_hash ON dht_records(author, hash);
    `);
    // `prev` da entrada fica fora do JSON para sobreviver ao apagamento: a marca de um post apagado ainda
    // liga a corrente (quem lê confere: a entrada anterior precisa ter exatamente esse hash).
    try {
      db.exec('ALTER TABLE dht_records ADD COLUMN prev TEXT');
    } catch {
      /* já existe */
    }
    // Moderação do OPERADOR (5e): autores que este supernó se recusa a guardar. Vale só aqui — não existe
    // moderação global (o autor continua nos outros supernós e republica). É decisão local de quem roda o supernó.
    db.exec(`
      CREATE TABLE IF NOT EXISTS operator_blocks (
        author TEXT PRIMARY KEY NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        at INTEGER NOT NULL
      );
    `);
    for (const r of db.prepare('SELECT author FROM operator_blocks').all() as { author: string }[]) this.blocked.add(r.author);
  }

  private readonly blocked = new Set<string>();

  isBlocked(author: string) {
    return this.blocked.has(author);
  }

  /** O operador deixa de guardar este autor: apaga o que tem dele e recusa o que vier. */
  block(author: string, reason = '', now = Date.now()): number {
    this.db.prepare('INSERT INTO operator_blocks (author, reason, at) VALUES (?, ?, ?) ON CONFLICT(author) DO UPDATE SET reason = excluded.reason').run(author, reason, now);
    this.blocked.add(author);
    return Number(this.db.prepare('DELETE FROM dht_records WHERE author = ?').run(author).changes);
  }

  unblock(author: string) {
    this.db.prepare('DELETE FROM operator_blocks WHERE author = ?').run(author);
    this.blocked.delete(author);
  }

  blockedList() {
    return this.db.prepare('SELECT author, reason, at FROM operator_blocks ORDER BY at DESC').all() as { author: string; reason: string; at: number }[];
  }

  put(info: RecInfo, now = Date.now()): PutResult {
    const { rec } = info;
    if (this.blocked.has(rec.author)) return { stored: false, reason: 'o operador deste supernó não guarda este autor' };
    const cur = this.db
      .prepare('SELECT ver, hash FROM dht_records WHERE type = ? AND author = ? AND slot = ?')
      .get(rec.type, rec.author, info.slot) as { ver: number; hash: string } | undefined;
    if (cur) {
      if (cur.hash === info.hash) return { stored: false, reason: 'já guardado' };
      if (rec.type === 'entry') return { stored: false, reason: 'conflito: já existe outra entrada com esse número' };
      // Imagem: o endereço é o hash dos bytes — outra cópia (de outro autor) é a mesma imagem.
      if (rec.type === 'blob') return { stored: false, reason: 'já guardado' };
      if (cur.ver > info.ver) return { stored: false, reason: 'já existe uma versão mais recente' };
      if (cur.ver === info.ver) return { stored: false, reason: 'conflito de versão' };
    }

    if (!cur && rec.type === 'name') {
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM dht_records WHERE type = 'name' AND dkey = ?").get(info.dkey.toString('hex')) as { n: number }).n;
      if (n >= MAX_PER_NAME) return { stored: false, reason: 'limite de contas com este nome neste supernó' };
    }
    if (!cur && rec.type === 'ref') {
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM dht_records WHERE type = 'ref' AND dkey = ?").get(info.dkey.toString('hex')) as { n: number }).n;
      if (n >= MAX_REFS_PER_POST) return { stored: false, reason: 'limite de interações neste post neste supernó' };
    }

    // Entrada já apagada pelo autor: guarda só a marca, nunca o conteúdo.
    const deleted =
      rec.type === 'entry' &&
      !!this.db.prepare("SELECT 1 FROM dht_records WHERE author = ? AND type = 'entry' AND target = ?").get(rec.author, info.hash);

    const bytes = deleted ? 0 : info.bytes;
    if (!this.makeRoom(rec.author, bytes - (cur ? this.bytesOf(rec.type, rec.author, info.slot) : 0))) {
      return { stored: false, reason: 'cota do autor neste supernó esgotada' };
    }

    this.db
      .prepare(
        `INSERT INTO dht_records (type, author, slot, dkey, ver, hash, target, prev, rec, bytes, deleted, stored_at, unresp_since)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(type, author, slot) DO UPDATE SET ver = excluded.ver, hash = excluded.hash, target = excluded.target,
           prev = excluded.prev, rec = excluded.rec, bytes = excluded.bytes, deleted = excluded.deleted, stored_at = excluded.stored_at`,
      )
      .run(
        rec.type,
        rec.author,
        info.slot,
        info.dkey.toString('hex'),
        info.ver,
        info.hash,
        info.target,
        rec.type === 'entry' ? String(rec.body.prev) : null,
        deleted ? null : info.text,
        bytes,
        deleted ? 1 : 0,
        now,
      );

    if (info.target) {
      // Apagamento: some o conteúdo da entrada alvo (a marca fica, para o log não ter "buraco").
      this.db
        .prepare("UPDATE dht_records SET rec = NULL, bytes = 0, deleted = 1 WHERE author = ? AND type = 'entry' AND hash = ?")
        .run(rec.author, info.target);
    }
    return { stored: true };
  }

  private bytesOf(type: string, author: string, slot: string): number {
    const r = this.db.prepare('SELECT bytes FROM dht_records WHERE type = ? AND author = ? AND slot = ?').get(type, author, slot) as
      | { bytes: number }
      | undefined;
    return r?.bytes ?? 0;
  }

  /** Abre espaço na cota apagando as entradas mais antigas (nunca head, backup ou apagamentos). */
  private makeRoom(author: string, extra: number): boolean {
    if (extra <= 0) return true;
    const used = () =>
      (this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS s FROM dht_records WHERE author = ?').get(author) as { s: number }).s;
    if (extra > this.quotaBytes) return false;
    while (used() + extra > this.quotaBytes) {
      const old = this.db
        .prepare("SELECT slot FROM dht_records WHERE author = ? AND type = 'entry' AND target IS NULL AND bytes > 0 ORDER BY slot LIMIT 1")
        .get(author) as { slot: string } | undefined;
      if (!old) return false;
      this.db.prepare("DELETE FROM dht_records WHERE author = ? AND type = 'entry' AND slot = ?").run(author, old.slot);
    }
    return true;
  }

  get(type: string, author: string): Rec | null {
    const r = this.db.prepare("SELECT rec FROM dht_records WHERE type = ? AND author = ? AND slot = ''").get(type, author) as
      | { rec: string | null }
      | undefined;
    return r?.rec ? (JSON.parse(r.rec) as Rec) : null;
  }

  /** Contas que usam este nome (só as ativas), as mais recentes primeiro. */
  names(dkeyHex: string, limit = 200): Rec[] {
    return (
      this.db
        .prepare("SELECT rec FROM dht_records WHERE type = 'name' AND dkey = ? ORDER BY ver DESC LIMIT 1000")
        .all(dkeyHex) as { rec: string }[]
    )
      .map((r) => JSON.parse(r.rec) as Rec)
      .filter((r) => r.body.active === true)
      .slice(0, limit);
  }

  /** Interações de um post (só as ativas), as mais recentes primeiro. */
  refs(dkeyHex: string, limit = 500): Rec[] {
    return (
      this.db.prepare("SELECT rec FROM dht_records WHERE type = 'ref' AND dkey = ? ORDER BY ver DESC LIMIT 5000").all(dkeyHex) as { rec: string }[]
    )
      .map((r) => JSON.parse(r.rec) as Rec)
      .filter((r) => r.body.active === true)
      .slice(0, limit);
  }

  /** Imagem pelo hash dos bytes. */
  blob(hash: string): Rec | null {
    const r = this.db.prepare("SELECT rec FROM dht_records WHERE type = 'blob' AND slot = ?").get(hash) as { rec: string | null } | undefined;
    return r?.rec ? (JSON.parse(r.rec) as Rec) : null;
  }

  /** Cabeça + entradas a partir de `from` (apagadas aparecem só como marca). */
  log(author: string, from: number, limit: number): { head: Rec | null; entries: (Rec | DeletedMark)[] } {
    const rows = this.db
      .prepare("SELECT slot, hash, prev, rec FROM dht_records WHERE author = ? AND type = 'entry' AND slot >= ? ORDER BY slot LIMIT ?")
      .all(author, String(Math.max(1, from)).padStart(10, '0'), Math.min(Math.max(1, limit), 200)) as {
      slot: string;
      hash: string;
      prev: string | null;
      rec: string | null;
    }[];
    return {
      head: this.get('head', author),
      entries: rows.map((r) => (r.rec ? (JSON.parse(r.rec) as Rec) : { seq: Number(r.slot), hash: r.hash, prev: r.prev ?? '', deleted: true as const })),
    };
  }

  /** Itens agrupados por chave do DHT (para replicação). Apagados não são oferecidos. */
  groups(): Map<string, SyncItem[]> {
    const rows = this.db.prepare('SELECT type, author, slot, dkey, ver FROM dht_records WHERE deleted = 0').all() as {
      type: string;
      author: string;
      slot: string;
      dkey: string;
      ver: number;
    }[];
    const out = new Map<string, SyncItem[]>();
    for (const r of rows) {
      const list = out.get(r.dkey) ?? [];
      list.push({ id: itemId(r.type, r.author, r.slot), type: r.type, author: r.author, slot: r.slot, ver: r.ver });
      out.set(r.dkey, list);
    }
    return out;
  }

  /** Dos itens oferecidos por outro supernó, quais faltam aqui (ou estão mais antigos). */
  want(items: SyncItem[]): string[] {
    const q = this.db.prepare('SELECT ver, deleted FROM dht_records WHERE type = ? AND author = ? AND slot = ?');
    const out: string[] = [];
    for (const it of items) {
      if (this.blocked.has(it.author)) continue; // bloqueado pelo operador: nem pede
      const cur = q.get(it.type, it.author, it.slot) as { ver: number; deleted: number } | undefined;
      if (!cur || (it.type !== 'entry' && cur.ver < it.ver)) out.push(it.id);
    }
    return out;
  }

  raw(id: string): string | null {
    const [type, author, slot] = id.split('|');
    const r = this.db.prepare('SELECT rec FROM dht_records WHERE type = ? AND author = ? AND slot = ?').get(type, author, slot ?? '') as
      | { rec: string | null }
      | undefined;
    return r?.rec ?? null;
  }

  /** Marca (ou desmarca) as chaves pelas quais este supernó deixou de responder. */
  setUnresponsible(dkey: string, since: number | null) {
    if (since === null) this.db.prepare('UPDATE dht_records SET unresp_since = NULL WHERE dkey = ?').run(dkey);
    else this.db.prepare('UPDATE dht_records SET unresp_since = ? WHERE dkey = ? AND unresp_since IS NULL').run(since, dkey);
  }

  unresponsibleSince(dkey: string): number | null {
    const r = this.db.prepare('SELECT MIN(unresp_since) AS s FROM dht_records WHERE dkey = ?').get(dkey) as { s: number | null };
    return r.s;
  }

  dropKey(dkey: string): number {
    return Number(this.db.prepare('DELETE FROM dht_records WHERE dkey = ?').run(dkey).changes);
  }

  /** Resumo por tipo e autor (para o admin). */
  summary(type?: string, authorPrefix?: string) {
    return this.db
      .prepare(
        `SELECT type, author, COUNT(*) AS n, SUM(bytes) AS bytes, SUM(deleted) AS deleted, MAX(unresp_since IS NOT NULL) AS handoff
         FROM dht_records WHERE (? IS NULL OR type = ?) AND (? IS NULL OR author LIKE ?)
         GROUP BY type, author ORDER BY author, type`,
      )
      .all(type ?? null, type ?? null, authorPrefix ?? null, `${authorPrefix ?? ''}%`) as {
      type: string;
      author: string;
      n: number;
      bytes: number;
      deleted: number;
      handoff: number;
    }[];
  }

  authors(prefix: string): string[] {
    return (this.db.prepare('SELECT DISTINCT author FROM dht_records WHERE author LIKE ?').all(`${prefix}%`) as { author: string }[]).map((r) => r.author);
  }

  totals() {
    return this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes, COUNT(DISTINCT author) AS authors FROM dht_records').get() as {
      n: number;
      bytes: number;
      authors: number;
    };
  }
}
