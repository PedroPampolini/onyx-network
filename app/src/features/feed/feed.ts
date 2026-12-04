import { useEffect, useState, useSyncExternalStore } from 'react';

import { OnyxTor, type LogEntry, type PostResult, type Ref } from '../../../modules/onyx-tor';
import { followsStore } from '../follows/follows';
import { identityStore } from '../identity/identityStore';
import { recovery } from '../identity/recovery';
import { fg } from '../net/activity';
import { isOnline, onBackOnline } from '../net/connectivity';
import { nodeStore } from '../node/nodeStore';
import { secureDb } from '../storage/secureDb';
import { backoffFor, createLock } from './sendQueue';

/**
 * Posts e feed (Fase 5c). Cada pessoa tem um LOG encadeado e assinado (seq + prev) na rede de supernós:
 *  - postar/responder/curtir = o nativo ASSINA a próxima entrada (rápido, sem rede); o app guarda e a FILA DE ENVIO
 *    publica em segundo plano (com novas tentativas). A tela não fica presa esperando o Tor;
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
  /** Meu post que ainda não chegou a nenhum supernó (está na fila de envio). */
  pending: boolean;
};

export type Reply = { author: string; seq: number; hash: string; text: string; ts: number; pending?: boolean };
export type Interactions = { likes: number; replies: Reply[]; /** quando o índice foi lido da rede (0 = nunca) */ at: number };

type Row = { author: string; seq: number; hash: string; kind: string; text: string | null; target: string | null; ts: number; deleted: number; published: number; rec: string | null };

const FIRST_READ = 50; // na primeira leitura de um autor, só os posts mais recentes
const hasNet = () => typeof OnyxTor?.postPublish === 'function';
const hasQueue = () => typeof OnyxTor?.entrySign === 'function';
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

// ------------------------------------------------------------------ fila de envio

type SendState = { pending: number; sending: boolean; lastError: string | null; retryAt: number };
let sendState: SendState = { pending: 0, sending: false, lastError: null, retryAt: 0 };
const sendListeners = new Set<() => void>();
const setSend = (p: Partial<SendState>) => {
  sendState = { ...sendState, ...p };
  sendListeners.forEach((l) => l());
};
export function useSendState(): SendState {
  return useSyncExternalStore(
    (l) => {
      sendListeners.add(l);
      return () => sendListeners.delete(l);
    },
    () => sendState,
  );
}

/** Uma publicação por vez (fila e republicação usam o mesmo cadeado). */
const exclusive = createLock();
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleFlush(delay = 0) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    flush().catch(() => {});
  }, delay);
}

/**
 * Publica as minhas entradas que ainda não chegaram à rede. Usa a republicação do nativo, que manda as entradas + uma
 * cabeça nova e reconstrói os "ref" das curtidas/respostas. Para um "desfazer" (delete de curtida/resposta), manda
 * junto a entrada desfeita, para o índice do post receber o ref inativo.
 */
async function flush(): Promise<void> {
  if (!OnyxTor || !hasNet() || !me()) return;
  await exclusive(async () => {
    const db = await secureDb();
    const pending = await db.getAllAsync<Row>('SELECT * FROM posts WHERE author = ? AND published = 0 AND rec IS NOT NULL ORDER BY seq', me());
    setSend({ pending: pending.length });
    if (!pending.length) {
      attempt = 0;
      setSend({ lastError: null, retryAt: 0 });
      return;
    }
    const targets = pending.filter((r) => r.kind === 'delete' && r.target).map((r) => r.target!);
    const undone = targets.length
      ? await db.getAllAsync<Row>(
          `SELECT * FROM posts WHERE author = ? AND rec IS NOT NULL AND hash IN (${targets.map(() => '?').join(',')})`,
          me(), ...targets,
        )
      : [];
    if (isOnline() === false) {
      // Sem internet: não gasta tentativa; o aviso de volta da conexão dispara o envio.
      setSend({ sending: false, lastError: 'sem internet', retryAt: 0 });
      return;
    }
    setSend({ sending: true });
    try {
      const r = await OnyxTor!.logRepublish([...undone, ...pending].map((x) => x.rec!));
      if (!r.nodes.length) throw new Error(r.failed.join(', ') || 'nenhum supernó respondeu');
      await db.runAsync(
        `UPDATE posts SET published = 1 WHERE author = ? AND seq IN (${pending.map(() => '?').join(',')})`,
        me(), ...pending.map((x) => x.seq),
      );
      nodeStore.log(`fila de envio: ${pending.length} entrada(s) publicada(s) em ${r.nodes.join(', ')}`);
      attempt = 0;
      setSend({ pending: 0, sending: false, lastError: null, retryAt: 0 });
      bump();
    } catch (e) {
      const wait = backoffFor(attempt++);
      setSend({ sending: false, lastError: errText(e), retryAt: Date.now() + wait });
      nodeStore.log(`fila de envio: falhou (${errText(e)}); nova tentativa em ${Math.round(wait / 1000)} s`);
      scheduleFlush(wait);
    }
  });
}

/** Assina e põe na fila (APK novo) ou publica na hora (APK antigo, sem `entrySign`). */
async function sign(kind: 'post' | 'reply' | 'like' | 'delete', text: string | null, to: string | null, toAuthor: string | null, legacy: () => Promise<PostResult>): Promise<{ r: PostResult; queued: boolean }> {
  if (hasQueue()) {
    const r = await OnyxTor!.entrySign!(kind, text, to, toAuthor);
    return { r, queued: true };
  }
  return { r: await fg(legacy), queued: false };
}

function afterSign(queued: boolean) {
  bump();
  if (queued) {
    setSend({ pending: sendState.pending + 1 });
    scheduleFlush(300);
  }
}

// ------------------------------------------------------------------ interações (cache do índice dos posts)

const refsCache = new Map<string, { refs: Ref[]; at: number }>();
let refsVersion = 0;
const refsListeners = new Set<() => void>();
const bumpRefs = () => {
  refsVersion++;
  refsListeners.forEach((l) => l());
};
const REFS_FRESH_MS = 60_000;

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
    const { r, queued } = await sign('post', text, null, null, () => OnyxTor!.postPublish(text));
    const published = r.nodes.length > 0;
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'post', text: text.trim(), target: null, ts: r.ts, deleted: false, rec: r.entry }], published);
    nodeStore.log(queued ? `post #${r.seq} assinado; enviando em segundo plano` : published ? `post #${r.seq} publicado em ${r.nodes.join(', ')}` : `post #${r.seq} guardado; vai para a rede na próxima tentativa`);
    afterSign(queued);
    return { author: me(), seq: r.seq, hash: r.hash, text: text.trim(), ts: r.ts, pending: !published };
  },

  async remove(post: Post) {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem posts.');
    const { r, queued } = await sign('delete', null, post.hash, null, () => OnyxTor!.postDelete(post.hash));
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    nodeStore.log(`post #${post.seq} apagado (entrada #${r.seq})`);
    afterSign(queued);
  },

  /**
   * Lê o que há de novo de cada autor seguido (3 por vez). Devolve quantos posts novos e quais autores falharam.
   * Um log que "mudou o passado" é recusado inteiro (o nativo confere a corrente).
   */
  async refresh(onProgress?: (done: number, total: number) => void): Promise<{ added: number; failed: string[] }> {
    if (!OnyxTor || !hasNet()) return { added: 0, failed: [] };
    await followsStore.ensureLoaded();
    const list = followsStore.getSnapshot();
    let added = 0;
    let done = 0;
    const failed: string[] = [];
    let i = 0;
    onProgress?.(0, list.length);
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
              bump(); // aparece assim que chega, sem esperar os outros autores
            }
          } catch (e) {
            failed.push(`${f.name}#${f.tag}`);
            nodeStore.log(`feed: ${f.name}#${f.tag}: ${errText(e)}`);
          } finally {
            onProgress?.(++done, list.length);
          }
        }
      }),
    );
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
      recovery.report('posts', 'run');
      let r: Awaited<ReturnType<NonNullable<typeof OnyxTor>['logRead']>> | null;
      try {
        r = await OnyxTor.logRead(me(), 1, '', 1000);
      } catch (e) {
        recovery.report('posts', 'fail', 'a rede não respondeu; tentando de novo em 1 min');
        throw e;
      }
      const posts = r?.entries.filter((e) => e.kind === 'post' && !e.deleted).length ?? 0;
      if (r?.entries.length) {
        await applyEntries(me(), r.entries);
        nodeStore.log(`posts: ${posts} post(s) meus recuperados da rede`);
        bump();
      }
      recovery.report('posts', r?.entries.length ? 'ok' : 'none', r?.entries.length ? `${posts} post(s)` : 'nenhum post na rede');
    } else recovery.report('posts', 'ok', `${mine.n} entrada(s) neste aparelho`);
    await exclusive(async () => {
      const recs = await db.getAllAsync<{ rec: string }>('SELECT rec FROM posts WHERE author = ? AND rec IS NOT NULL ORDER BY seq', me());
      if (!recs.length) return;
      const r = await OnyxTor!.logRepublish(recs.map((x) => x.rec));
      if (r.nodes.length) {
        await db.runAsync('UPDATE posts SET published = 1 WHERE author = ? AND published = 0', me());
        attempt = 0;
        setSend({ pending: 0, lastError: null, retryAt: 0 });
        bump();
      }
    });
  },

  /** Tenta mandar a fila agora (ex.: a pessoa tocou em "tentar agora"). */
  sendNow: () => scheduleFlush(0),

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
    const { r, queued } = await sign('like', null, post.hash, post.author, () => OnyxTor!.postLike(post.hash, post.author));
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'like', text: null, target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    afterSign(queued);
    bumpRefs();
  },

  async unlike(post: Post) {
    if (!OnyxTor || !hasNet()) return;
    const l = await feedStore.myLike(post);
    if (!l) return;
    const { r, queued } = await sign('delete', null, l.hash, null, () => OnyxTor!.undoInteraction('like', l.seq, l.hash, post.hash, post.author));
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: l.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    afterSign(queued);
    bumpRefs();
  },

  async reply(post: Post, text: string) {
    if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem interações.');
    const { r, queued } = await sign('reply', text, post.hash, post.author, () => OnyxTor!.postReply(text, post.hash, post.author));
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'reply', text: text.trim(), target: post.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    nodeStore.log(queued ? `resposta #${r.seq} assinada; enviando em segundo plano` : 'resposta publicada');
    afterSign(queued);
    bumpRefs();
  },

  /** Apaga uma resposta MINHA (entrada "delete" + ref inativo no índice do post). */
  async removeReply(reply: { seq: number; hash: string }, post: Post) {
    if (!OnyxTor || !hasNet()) return;
    const { r, queued } = await sign('delete', null, reply.hash, null, () => OnyxTor!.undoInteraction('reply', reply.seq, reply.hash, post.hash, post.author));
    await applyEntries(me(), [{ seq: r.seq, hash: r.hash, prev: '', kind: 'delete', text: null, target: reply.hash, ts: r.ts, deleted: false, rec: r.entry }], r.nodes.length > 0);
    afterSign(queued);
    bumpRefs();
  },

  /** Lê o índice do post na rede e guarda em cache (assinaturas conferidas pelo nativo). */
  async fetchRefs(post: Pick<Post, 'hash'>): Promise<void> {
    if (!OnyxTor || !hasNet()) return;
    const refs = await OnyxTor.getRefs(post.hash);
    refsCache.set(post.hash, { refs, at: Date.now() });
    bumpRefs();
  },

  /** O índice deste post foi lido há pouco? (o adiantamento pula os que estão frescos) */
  refsFresh: (hash: string) => Date.now() - (refsCache.get(hash)?.at ?? 0) < REFS_FRESH_MS,

  /**
   * Interações do post: as dos OUTROS vêm do índice na rede (cache); as MINHAS vêm do meu log local, que é a fonte
   * certa (inclui o que ainda está na fila e desconta o que eu desfiz). Contagens aproximadas.
   */
  async interactions(post: Pick<Post, 'hash'>): Promise<Interactions> {
    const c = refsCache.get(post.hash);
    const mine = await (await secureDb()).getAllAsync<Row>(
      `SELECT * FROM posts WHERE author = ? AND kind IN ('reply', 'like') AND target = ? AND deleted = 0`,
      me(), post.hash,
    );
    const others = (c?.refs ?? []).filter((r) => r.author !== me());
    const all = [
      ...others.map((r) => ({ ...r, pending: false })),
      ...mine.map((m) => ({ author: m.author, kind: m.kind as 'reply' | 'like', seq: m.seq, hash: m.hash, text: m.text, ts: m.ts, pending: !m.published })),
    ];
    return {
      likes: new Set(all.filter((r) => r.kind === 'like').map((r) => r.author)).size,
      replies: all
        .filter((r) => r.kind === 'reply')
        .map((r) => ({ author: r.author, seq: r.seq, hash: r.hash, text: r.text ?? '', ts: r.ts, pending: r.pending }))
        .sort((a, b) => a.ts - b.ts),
      at: c?.at ?? 0,
    };
  },

  async clear() {
    await (await secureDb()).runAsync('DELETE FROM posts');
    refsCache.clear();
    bump();
  },
};

// Internet voltou: manda a fila na hora (o Tor leva alguns segundos para refazer os circuitos).
onBackOnline(() => {
  if (sendState.pending) {
    attempt = 0;
    scheduleFlush(3_000);
  }
});

// Ao ficar pronto (uma vez por execução): sincroniza os meus posts e atualiza o feed.
let started = false;
if (OnyxTor && hasNet()) {
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status !== 'ready') return;
    if (started) {
      // Voltou a ficar pronto (ex.: rede caiu e voltou): tenta a fila de novo.
      if (sendState.pending) scheduleFlush(2_000);
      return;
    }
    started = true;
    let tries = 0;
    const sync = () =>
      feedStore
        .syncMine()
        .catch((e) => {
          nodeStore.log(`posts: não deu para sincronizar agora (${errText(e)})`);
          if (++tries < 5) setTimeout(sync, 60_000); // ex.: aparelho restaurado com a rede ainda fraca
        })
        .finally(() => flush().catch(() => {}));
    setTimeout(() => {
      sync();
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

/** Interações do post (do cache + as minhas), atualizadas quando o cache ou o meu log mudam. null = carregando. */
export function useInteractions(post: Pick<Post, 'hash'> | null | undefined): Interactions | null {
  const rv = useSyncExternalStore(
    (l) => {
      refsListeners.add(l);
      return () => refsListeners.delete(l);
    },
    () => refsVersion,
  );
  const v = useSyncExternalStore(subscribe, () => version);
  const [data, setData] = useState<Interactions | null>(null);
  const hash = post?.hash;
  useEffect(() => {
    if (!hash) return;
    let alive = true;
    feedStore
      .interactions({ hash })
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [hash, rv, v]);
  return data;
}
