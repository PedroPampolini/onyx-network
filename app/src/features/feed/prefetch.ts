import { prefetch } from '../net/activity';
import { fetchPhoto, fetchProfile, profileFresh } from '../profile/profileStore';
import { feedStore, type Post } from './feed';

/**
 * Adiantamento do feed (roda só com a rede ociosa — ver net/activity):
 *  - para os posts na tela e os próximos: o índice de interações (curtidas/respostas) e o perfil/foto do autor, para
 *    abrir a conversa ou o perfil já com tudo;
 *  - de tempos em tempos, com o app aberto, busca posts novos de quem eu sigo (o "puxar para atualizar" fica rápido).
 */
export function prefetchPosts(posts: Post[], opts: { front?: boolean } = {}) {
  // Na frente: o primeiro da lista é o que está mais acima na tela; insere de trás para frente para manter a ordem.
  const list = opts.front ? [...posts].reverse() : posts;
  for (const p of list) {
    if (!p.pending && !feedStore.refsFresh(p.hash)) {
      prefetch(`refs:${p.hash}`, () => (feedStore.refsFresh(p.hash) ? Promise.resolve() : feedStore.fetchRefs(p)), opts);
    }
    if (!profileFresh(p.author)) {
      prefetch(`profile:${p.author}`, async () => {
        const prof = await fetchProfile(p.author);
        if (prof?.photo) await fetchPhoto(prof.photo);
      }, opts);
    }
  }
}

const FEED_EVERY_MS = 3 * 60_000;
let feedTimer: ReturnType<typeof setInterval> | null = null;
let lastFeed = 0;

/** Enquanto a tela do feed estiver aberta: atualiza em segundo plano a cada ~3 min (se a rede estiver ociosa). */
export function startFeedPrefetch(): () => void {
  const tick = () => {
    if (Date.now() - lastFeed < FEED_EVERY_MS - 5_000) return;
    prefetch('feed:refresh', async () => {
      lastFeed = Date.now();
      await feedStore.refresh();
    });
  };
  if (!feedTimer) feedTimer = setInterval(tick, 30_000);
  return () => {
    if (feedTimer) clearInterval(feedTimer);
    feedTimer = null;
  };
}

/** O "puxar para atualizar" também conta como atualização (o adiantamento não repete logo em seguida). */
export const markFeedRefreshed = () => {
  lastFeed = Date.now();
};
