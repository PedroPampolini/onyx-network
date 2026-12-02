import { secureDb } from '../storage/secureDb';

/**
 * Contatos conhecidos (Fase 1: adicionados por QR/cartão; Fase 5a: pela busca de perfis).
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
  /** nome#tag do perfil público (Fase 5a), ou null. Coluna "username" por histórico (era o @ do cartório). */
  username: string | null;
  addedAt: number;
  updatedAt: number;
};

type Row = {
  root: string;
  name: string;
  onion: string;
  device: string;
  card: string;
  status: ContactStatus;
  username: string | null;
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
  username: r.username ?? null,
  addedAt: r.added_at,
  updatedAt: r.updated_at,
});

export async function listContacts(): Promise<Contact[]> {
  const rows = await (await secureDb()).getAllAsync<Row>('SELECT * FROM contacts ORDER BY name COLLATE NOCASE');
  return rows.map(fromRow);
}

/** Insere ou atualiza (mesma raiz = mesma pessoa; onion/device/nome/status podem mudar). */
export async function upsertContact(c: Omit<Contact, 'addedAt' | 'updatedAt'>): Promise<void> {
  const now = Date.now();
  await (await secureDb()).runAsync(
    `INSERT INTO contacts (root, name, onion, device, card, status, username, added_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(root) DO UPDATE SET name = excluded.name, onion = excluded.onion, device = excluded.device,
       card = excluded.card, status = excluded.status, username = COALESCE(excluded.username, contacts.username),
       updated_at = excluded.updated_at`,
    c.root, c.name, c.onion, c.device, c.card, c.status, c.username, now, now,
  );
}

export async function setContactStatus(root: string, status: ContactStatus): Promise<void> {
  await (await secureDb()).runAsync('UPDATE contacts SET status = ?, updated_at = ? WHERE root = ?', status, Date.now(), root);
}

/** Apaga o contato E o histórico com ele. */
export async function deleteContact(root: string): Promise<void> {
  const db = await secureDb();
  // withTransactionAsync (mesma conexão, com a chave do SQLCipher) — ver secureDb.ts.
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM messages WHERE peer_root = ?', root);
    await db.runAsync('DELETE FROM contacts WHERE root = ?', root);
  });
}

/** Usado ao apagar a identidade: some com contatos e mensagens. */
export async function clearContacts(): Promise<void> {
  const db = await secureDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM messages');
    await db.runAsync('DELETE FROM contacts');
    await db.runAsync('DELETE FROM lookup_cache');
  });
}
