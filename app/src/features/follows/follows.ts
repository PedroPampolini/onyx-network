import { useSyncExternalStore } from 'react';

import { secureDb } from '../storage/secureDb';

/**
 * Quem eu sigo (Fase 5b). Lista LOCAL, no banco cifrado: nunca vai para a rede, então nenhum supernó sabe quem
 * segue quem e não existe contagem de seguidores (ela exigiria publicar o grafo social).
 *
 * É separada dos contatos do chat: seguir não dá acesso ao seu endereço nem abre conversa.
 * `name/tag/display/photo` são um retrato do perfil (para mostrar offline), atualizado quando o perfil é lido.
 * `lastSeq/lastHash` marcam até onde o feed já leu o log do autor (Fase 5c).
 */
export type Follow = {
  root: string;
  name: string;
  tag: string;
  display: string;
  photo: string;
  followedAt: number;
  lastSeq: number;
  lastHash: string;
};

type Row = {
  root: string;
  name: string;
  tag: string;
  display: string;
  photo: string;
  followed_at: number;
  last_seq: number;
  last_hash: string;
};

const fromRow = (r: Row): Follow => ({
  root: r.root,
  name: r.name,
  tag: r.tag,
  display: r.display,
  photo: r.photo,
  followedAt: r.followed_at,
  lastSeq: r.last_seq,
  lastHash: r.last_hash,
});

let list: Follow[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function reload() {
  loading = secureDb()
    .then((db) => db.getAllAsync<Row>('SELECT * FROM follows ORDER BY followed_at DESC'))
    .then((rows) => {
      list = rows.map(fromRow);
      loaded = true;
      notify();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export type ProfileSnapshot = { name: string; tag: string; display?: string; photo?: string };

export const followsStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    if (!loaded && !loading) reload().catch(() => {});
    return () => listeners.delete(l);
  },
  getSnapshot: () => list,
  ensureLoaded: () => (loaded ? Promise.resolve() : (loading ?? reload())),
  isFollowing: (root: string) => list.some((f) => f.root === root),

  async follow(root: string, p: ProfileSnapshot, now = Date.now()) {
    await (await secureDb()).runAsync(
      `INSERT INTO follows (root, name, tag, display, photo, followed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(root) DO UPDATE SET name = excluded.name, tag = excluded.tag, display = excluded.display,
         photo = excluded.photo, updated_at = excluded.updated_at`,
      root, p.name, p.tag, p.display ?? '', p.photo ?? '', now, now,
    );
    await reload();
  },

  async unfollow(root: string) {
    await (await secureDb()).runAsync('DELETE FROM follows WHERE root = ?', root);
    await reload();
  },

  /** Perfil lido de novo: atualiza o retrato (só de quem eu sigo; não cria). */
  async refreshSnapshot(root: string, p: ProfileSnapshot) {
    const cur = list.find((f) => f.root === root);
    if (!cur) return;
    const display = p.display ?? '';
    const photo = p.photo ?? '';
    if (cur.name === p.name && cur.tag === p.tag && cur.display === display && cur.photo === photo) return;
    await (await secureDb()).runAsync(
      'UPDATE follows SET name = ?, tag = ?, display = ?, photo = ?, updated_at = ? WHERE root = ?',
      p.name, p.tag, display, photo, Date.now(), root,
    );
    await reload();
  },

  /** Feed (5c): até onde o log do autor já foi lido. */
  async setCursor(root: string, lastSeq: number, lastHash: string) {
    await (await secureDb()).runAsync('UPDATE follows SET last_seq = ?, last_hash = ? WHERE root = ?', lastSeq, lastHash, root);
    await reload();
  },

  /** Backup (restaurar a frase): só ADICIONA quem falta. */
  async importBackup(items: Pick<Follow, 'root' | 'name' | 'tag' | 'display' | 'photo' | 'followedAt'>[]) {
    await followsStore.ensureLoaded();
    const db = await secureDb();
    let n = 0;
    for (const f of items) {
      if (!f?.root || !f.name || !/^\d{6}$/.test(f.tag ?? '') || list.some((x) => x.root === f.root)) continue;
      await db.runAsync(
        'INSERT OR IGNORE INTO follows (root, name, tag, display, photo, followed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        f.root, f.name, f.tag, f.display ?? '', f.photo ?? '', f.followedAt || Date.now(), Date.now(),
      );
      n++;
    }
    if (n) await reload();
    return n;
  },

  async clear() {
    await (await secureDb()).runAsync('DELETE FROM follows');
    await reload();
  },
};

export function useFollows(): Follow[] {
  return useSyncExternalStore(followsStore.subscribe, followsStore.getSnapshot);
}

export function useIsFollowing(root: string | undefined): boolean {
  const l = useFollows();
  return !!root && l.some((f) => f.root === root);
}
