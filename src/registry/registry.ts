import type { DatabaseSync } from 'node:sqlite';

import type { IdentityCard } from '../protocol/card.ts';
import { decodeVerifiedCard, encodeCard } from '../protocol/card.ts';
import { ascii, b64, signEd25519 } from '../protocol/crypto.ts';
import { certSignedBytes, encodeCert, issueCert, type UsernameCert } from './certificate.ts';
import { consistencyProof, inclusionProof, leafHash, rootHash } from './merkle.ts';
import { normalizeUsername, USERNAME_PROBLEM_TEXT, validateUsername } from './username.ts';

/** Cabeçalho assinado do log ("signed tree head"). */
export type TreeHead = { size: number; root: string; ts: number; sig: string };

export const sthSignedBytes = (size: number, root: string, ts: number) => ascii(`onyx-sth-v1|${size}|${root}|${ts}`);

export class RegistryError extends Error {}

/**
 * Cartório de @username + log de transparência append-only.
 * Cada registro vira uma folha do log (dado = bytes assinados do certificado).
 */
export class Registry {
  private leaves: Buffer[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly registrySeed: Uint8Array,
    readonly registryKey: string,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS usernames (
        username TEXT PRIMARY KEY NOT NULL,
        root TEXT NOT NULL UNIQUE,
        cert TEXT NOT NULL,
        log_index INTEGER NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS log_entries (
        idx INTEGER PRIMARY KEY NOT NULL,
        data BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cards (
        root TEXT PRIMARY KEY NOT NULL,
        card TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    const rows = db.prepare('SELECT data FROM log_entries ORDER BY idx').all() as { data: Uint8Array }[];
    this.leaves = rows.map((r) => leafHash(Buffer.from(r.data)));
  }

  get size(): number {
    return this.leaves.length;
  }

  check(input: string): { username: string; available: boolean; reason?: string } {
    const username = normalizeUsername(input);
    const problem = validateUsername(username);
    if (problem) return { username, available: false, reason: USERNAME_PROBLEM_TEXT[problem] };
    const taken = this.db.prepare('SELECT 1 FROM usernames WHERE username = ?').get(username);
    return taken ? { username, available: false, reason: 'já está em uso' } : { username, available: true };
  }

  /** Registra @username para a identidade AUTENTICADA `root`. Imutável: uma identidade, um nome. */
  register(input: string, root: string, now = Date.now()) {
    const { username, available, reason } = this.check(input);
    const existing = this.byRoot(root);
    if (existing) throw new RegistryError(`esta identidade já é @${existing.u} (username não pode ser alterado)`);
    if (!available) throw new RegistryError(`@${username}: ${reason}`);

    const idx = this.leaves.length;
    const cert = issueCert(this.registrySeed, this.registryKey, username, root, now, idx);
    const data = certSignedBytes(cert.u, cert.root, cert.ts, cert.idx);
    const encoded = encodeCert(cert);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO log_entries (idx, data) VALUES (?, ?)').run(idx, data);
      this.db.prepare('INSERT INTO usernames (username, root, cert, log_index, created_at) VALUES (?, ?, ?, ?, ?)').run(
        username, root, encoded, idx, now,
      );
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw new RegistryError(`não foi possível registrar: ${(e as Error).message}`);
    }
    this.leaves.push(leafHash(data));
    return { cert: encoded, ...this.proof(idx) };
  }

  byRoot(root: string): UsernameCert | null {
    const row = this.db.prepare('SELECT cert FROM usernames WHERE root = ?').get(root) as { cert: string } | undefined;
    return row ? (JSON.parse(Buffer.from(row.cert.slice('onyxu1:'.length), 'base64url').toString('utf8')) as UsernameCert) : null;
  }

  certByRoot(root: string): string | null {
    const row = this.db.prepare('SELECT cert FROM usernames WHERE root = ?').get(root) as { cert: string } | undefined;
    return row?.cert ?? null;
  }

  /** Busca por @username: certificado + último cartão conhecido (para adicionar o contato). */
  lookup(input: string) {
    const username = normalizeUsername(input);
    const row = this.db.prepare('SELECT cert, root, log_index FROM usernames WHERE username = ?').get(username) as
      | { cert: string; root: string; log_index: number }
      | undefined;
    if (!row) return null;
    const card = this.db.prepare('SELECT card FROM cards WHERE root = ?').get(row.root) as { card: string } | undefined;
    return { username, cert: row.cert, card: card?.card ?? null, ...this.proof(row.log_index) };
  }

  /** Último cartão conhecido de uma raiz (contato que mudou de .onion consulta aqui). */
  cardByRoot(root: string): string | null {
    const row = this.db.prepare('SELECT card FROM cards WHERE root = ?').get(root) as { card: string } | undefined;
    return row?.card ?? null;
  }

  /** Guarda o cartão mais recente de quem se conectou (o .onion pode mudar). Um cartão mais antigo não substitui. */
  rememberCard(card: IdentityCard, now = Date.now()) {
    const cur = this.cardByRoot(card.root);
    if (cur) {
      try {
        if (decodeVerifiedCard(cur).issuedAt > card.issuedAt) return;
      } catch {
        // cartão guardado ilegível: substitui
      }
    }
    this.db
      .prepare(
        `INSERT INTO cards (root, card, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(root) DO UPDATE SET card = excluded.card, updated_at = excluded.updated_at`,
      )
      .run(card.root, encodeCard(card), now);
  }

  treeHead(now = Date.now()): TreeHead {
    const root = b64(rootHash(this.leaves));
    const size = this.leaves.length;
    return { size, root, ts: now, sig: b64(signEd25519(this.registrySeed, sthSignedBytes(size, root, now))) };
  }

  /**
   * Prova de que o log de tamanho `second` estende o de tamanho `first` (nada reescrito),
   * junto com o tree head assinado do tamanho `second`. second ≤ tamanho atual.
   */
  consistency(first: number, second: number, now = Date.now()) {
    if (!Number.isInteger(first) || !Number.isInteger(second) || first < 0 || first > second || second > this.leaves.length) {
      throw new RegistryError('intervalo de consistência inválido');
    }
    const prefix = this.leaves.slice(0, second);
    const root = b64(rootHash(prefix));
    const sth: TreeHead = { size: second, root, ts: now, sig: b64(signEd25519(this.registrySeed, sthSignedBytes(second, root, now))) };
    return { proof: consistencyProof(prefix, first).map(b64), sth };
  }

  private proof(idx: number) {
    return { proof: inclusionProof(this.leaves, idx).map(b64), sth: this.treeHead() };
  }
}
