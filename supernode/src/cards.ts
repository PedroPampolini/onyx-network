import type { DatabaseSync } from 'node:sqlite';

import { decodeVerifiedCard, encodeCard, type IdentityCard } from './protocol/card.ts';

/**
 * Último cartão conhecido de cada raiz (ADR 0019): o supernó guarda o cartão de quem se conecta e o entrega em
 * `card.get`, para um contato achar o endereço novo de quem trocou de .onion. Só substitui por um MAIS NOVO.
 * (Na rede, o mesmo papel é do registro "card" — ADR 0021.)
 */
export class Cards {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cards (
        root TEXT PRIMARY KEY NOT NULL,
        card TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  byRoot(root: string): string | null {
    const row = this.db.prepare('SELECT card FROM cards WHERE root = ?').get(root) as { card: string } | undefined;
    return row?.card ?? null;
  }

  remember(card: IdentityCard, now = Date.now()) {
    const cur = this.byRoot(card.root);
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
}
