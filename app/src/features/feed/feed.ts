import { useEffect, useState, useSyncExternalStore } from 'react';

import { OnyxTor, type LogEntry } from '../../../modules/onyx-tor';
import { followsStore } from '../follows/follows';
import { identityStore } from '../identity/identityStore';
import { nodeStore } from '../node/nodeStore';
import { secureDb } from '../storage/secureDb';

/**
 * Posts e feed (Fase 5c). Cada pessoa tem um LOG encadeado e assinado (seq + prev) na rede de supernós:
 *  - postar = o nativo assina a próxima entrada + cabeça nova e publica nos K responsáveis;
 *  - o app guarda as próprias entradas (registro assinado) e REPUBLICA ao ficar pronto (mantém as réplicas e cobre
 *    publicações que falharam);
 *  - feed = posts de quem eu sigo + os meus, em ordem cronológica (sem algoritmo). Para cada autor seguido, o app lê
 *    só o que veio depois do último número que já leu, conferindo que a corrente continua do hash que já tinha;
 *  - apagar = entrada "delete" assinada; o conteúdo some daqui e dos supernós (quem já copiou pode ter guardado).
 */
export type Post = {
  author: string;
  seq: number;
  hash: string;
  text: string;
  ts: number;
  /** Meu post que ainda não chegou a nenhum supernó (vai na próxima republicação). */
  pending: boolean;
};

type Row = { author: string; seq: number; hash: string; kind: string; text: string | null; ts: number; deleted: number; published: number };

const FIRST_READ = 50; // na primeira leitura de um autor, só os posts mais recentes
const hasNet = () => typeof OnyxTor?.postPublish === 'function';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const me = () => identityStore.getSnapshot().root ?? '';

let version = 0;
const listeners = new Set<() => void>();
const bump = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const toPost = (r: Row): Post => ({ author: r.author, seq: r.seq, hash: r.hash, text: r.text ?? '', ts: r.ts, pending: !r.published });

/** Grava entradas lidas (ou publicadas) e aplica apagamentos. */
async function applyEntries(author: string, entries: (LogEntry & { rec?: string | null })[], published = true) {
  const db = await secureDb();
  await db.withTransactionAsync(async () => {
    for (const e of entries) {
      if (e.deleted) {
        await db.runAsync(
          `INSERT INTO posts (author, seq, hash, kind, ts, deleted) VALUES (?, ?, ?, 'post', 0, 1)
           ON CONFLICT(author, seq) DO UPDATE SET deleted = 1, text = NULL`,
          author, e.seq, e.hash,
        );
        continue;
      }
      await db.runAsync(
        `INSERT OR IGNORE INTO posts (author, seq, hash, kind, text, target, ts, rec, published) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        author, e.seq, e.hash, e.kind, e.kind === 'post' || e.kind === 'reply' ? e.text : null, e.target, e.ts, author === me() ? (e.rec ?? null) : null, published ? 1 : 0,
      );
      if (e.kind === 'delete' && e.target) {
        await db.runAsync('UPDATE posts SET deleted = 1, text = NULL WHERE author = ? AND hash = ?', author, e.target);
      }
    }
  });
}

export const feedStore = {
  subscribe,
  getVersion: () => version,

  /** Feed: meus posts + de quem eu sigo, mais novos primeiro. */
  async feed(limit = 200): Promise<Post[]> {
    const rows = await (await secureDb()).getAllAsync<Row>(
      `SELECT * FROM posts WHERE kind = 'post' AND deleted = 0 AND (author = ? OR author IN (SELECT root FROM follows))
       ORDER BY ts DESC LIMIT ?`,
      me(), limit,
    );
    return rows.map(toPost);
  },

  async byAuthor(author: string, limit = 100): Promise<Post[]> {
    const rows = await (await secureDb()).getAllAsync<Row>(
      `SELECT * FROM posts WHERE author = ? AND kind = 'post' AND deleted = 0 ORDER BY seq DESC LIMIT ?`,
      author, limit,
    );
    return rows.map(toPost);
  },

  async publish(text: string): Promise<Post> {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem posts.');
    const r = await OnyxTor.postPublish(text);
    const published = r.nodes.length > 0;
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'post', text: text.trim(), target: null, ts: r.ts, deleted: false, rec: r.entry }], published);
    nodeStore.log(published ? `post #${r.seq} publicado em ${r.nodes.join(', ')}` : `post #${r.seq} guardado; vai para a rede na próxima tentativa`);
    bump();
    return { author: me(), seq: r.seq, hash: r.hash, text: text.trim(), ts: r.ts, pending: !published };
  },

  async remove(post: Post) {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem posts.');
    const r = await OnyxTor.postDelete(post.hash);
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    nodeStore.log(`post #${post.seq} apagado (entrada #${r.seq})`);
    bump();
  },

  /**
   * Lê o que há de novo de cada autor seguido (3 por vez). Devolve quantos posts novos e quais autores falharam.
   * Um log que "mudou o passado" é recusado inteiro (o nativo confere a corrente).
   */
  async refresh(): Promise<{ added: number; failed: string[] }> {
    if (!OnyxTor || !hasNet()) return { added: 0, failed: [] };
    await followsStore.ensureLoaded();
    const list = followsStore.getSnapshot();
    let added = 0;
    const failed: string[] = [];
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(3, list.length) }, async () => {
        while (i < list.length) {
          const f = list[i++];
          try {
            const r = await OnyxTor!.logRead(f.root, f.lastSeq + 1, f.lastHash, FIRST_READ);
            if (r.headSeq > f.lastSeq) {
              await applyEntries(f.root, r.entries);
              added += r.entries.filter((e) => e.kind === 'post' && !e.deleted).length;
              await followsStore.setCursor(f.root, r.headSeq, r.headHash);
            }
          } catch (e) {
            failed.push(`${f.name}#${f.tag}`);
            nodeStore.log(`feed: ${f.name}#${f.tag}: ${errText(e)}`);
          }
        }
      }),
    );
    if (added) bump();
    return { added, failed };
  },

  /** Posts de alguém que eu não sigo (perfil público): lê os mais recentes direto da rede e guarda em cache. */
  async loadAuthor(author: string): Promise<void> {
    if (!OnyxTor || !hasNet()) return;
    const r = await OnyxTor.logRead(author, 1, '', FIRST_READ);
    if (r.entries.length) {
      await applyEntries(author, r.entries);
      bump();
    }
  },

  /**
   * Ao ficar pronto: (1) aparelho restaurado sem posts locais → baixa o próprio log; (2) republica as minhas
   * entradas + cabeça nova (cobre posts que não chegaram a nenhum supernó).
   */
  async syncMine(): Promise<void> {
    if (!OnyxTor || !hasNet() || !me()) return;
    const db = await secureDb();
    const mine = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM posts WHERE author = ?', me());
    if (!mine?.n) {
      const r = await OnyxTor.logRead(me(), 1, '', 1000).catch(() => null);
      if (r?.entries.length) {
        await applyEntries(me(), r.entries);
        nodeStore.log(`posts: ${r.entries.filter((e) => e.kind === 'post' && !e.deleted).length} post(s) meus recuperados da rede`);
        bump();
      }
    }
    const recs = await db.getAllAsync<{ rec: string }>('SELECT rec FROM posts WHERE author = ? AND rec IS NOT NULL ORDER BY seq', me());
    if (!recs.length) return;
    const r = await OnyxTor.logRepublish(recs.map((x) => x.rec));
    if (r.nodes.length) {
      await db.runAsync('UPDATE posts SET published = 1 WHERE author = ? AND published = 0', me());
      bump();
    }
  },

  // ------------------------------------------------------------ 5d: interações

  /** O post pelo hash (do cache local), para abrir a conversa. */
  async byHash(author: string, hash: string): Promise<Post | null> {
    const r = await (await secureDb()).getFirstAsync<Row>(
      `SELECT * FROM posts WHERE author = ? AND hash = ? AND kind = 'post' AND deleted = 0`,
      author, hash,
    );
    return r ? toPost(r) : null;
  },

  /** Minha curtida ativa neste post (seq/hash da entrada), ou null. */
  async myLike(post: Pick<Post, 'hash'>): Promise<{ seq: number; hash: string } | null> {
    return (await secureDb()).getFirstAsync<{ seq: number; hash: string }>(
      `SELECT seq, hash FROM posts WHERE author = ? AND kind = 'like' AND target = ? AND deleted = 0 ORDER BY seq DESC LIMIT 1`,
      me(), post.hash,
    );
  },

  async like(post: Post) {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem interações.');
    if (await feedStore.myLike(post)) return;
    const r = await OnyxTor.postLike(post.hash, post.author);
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'like', text: null, target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    bump();
  },

  async unlike(post: Post) {
    if (!OnyxTor || !hasNet()) return;
    const l = await feedStore.myLike(post);
    if (!l) return;
    const r = await OnyxTor.undoInteraction('like', l.seq, l.hash, post.hash, post.author);
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: l.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    bump();
  },

  async reply(post: Post, text: string) {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem interações.');
    const r = await OnyxTor.postReply(text, post.hash, post.author);
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'reply', text: text.trim(), target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    nodeStore.log(`resposta publicada (índice do post em ${r.refNodes.join(', ') || 'nenhum supernó ainda'})`);
    bump();
  },

  /** Apaga uma resposta MINHA (entrada "delete" + ref inativo no índice do post). */
  async removeReply(reply: { seq: number; hash: string }, post: Post) {
    if (!OnyxTor || !hasNet()) return;
    const r = await OnyxTor.undoInteraction('reply', reply.seq, reply.hash, post.hash, post.author);
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: reply.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    bump();
  },

  /**
   * Interações do post, lidas do índice na rede (assinadas por quem interagiu; contagens aproximadas).
   * As minhas que ainda não chegaram à rede entram pelo cache local.
   */
  async interactions(post: Post): Promise<{ likes: number; replies: { author: string; seq: number; hash: string; text: string; ts: number }[] }> {
    const refs = OnyxTor && hasNet() ? await OnyxTor.getRefs(post.hash) : [];
    const mine = await (await secureDb()).getAllAsync<Row>(
      `SELECT * FROM posts WHERE author = ? AND kind IN ('reply', 'like') AND target = ? AND deleted = 0`,
      me(), post.hash,
    );
    const key = (a: string, s: number) => `${a}:${s}`;
    const seen = new Set(refs.map((r) => key(r.author, r.seq)));
    const all = [...refs, ...mine.filter((m) => !seen.has(key(m.author, m.seq))).map((m) => ({ author: m.author, kind: m.kind as 'reply' | 'like', seq: m.seq, hash: m.hash, text: m.text, ts: m.ts }))];
    return {
      likes: new Set(all.filter((r) => r.kind === 'like').map((r) => r.author)).size,
      replies: all.filter((r) => r.kind === 'reply').map((r) => ({ author: r.author, seq: r.seq, hash: r.hash, text: r.text ?? '', ts: r.ts })).sort((a, b) => a.ts - b.ts),
    };
  },

  async clear() {
    await (await secureDb()).runAsync('DELETE FROM posts');
    bump();
  },
};

// Ao ficar pronto (uma vez por execução): sincroniza os meus posts e atualiza o feed.
let started = false;
if (OnyxTor && hasNet()) {
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status !== 'ready' || started) return;
    started = true;
    setTimeout(() => {
      feedStore.syncMine().catch((e) => nodeStore.log(`posts: não deu para sincronizar agora (${errText(e)})`));
      feedStore.refresh().catch(() => {});
    }, 8_000);
  });
}

/** Lista que se atualiza quando o feed muda. */
export function usePosts(load: () => Promise<Post[]>, deps: unknown[]): Post[] | null {
  const v = useSyncExternalStore(subscribe, () => version);
  const [posts, setPosts] = useState<Post[] | null>(null);
  useEffect(() => {
    let alive = true;
    load()
      .then((p) => alive && setPosts(p))
      .catch(() => alive && setPosts([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, ...deps]);
  return posts;
}
