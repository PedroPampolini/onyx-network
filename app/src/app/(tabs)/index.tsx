import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { Button, Card, IconButton, InlineLoader, NetLoader, Screen, ScreenHeader, SegmentedTabs, Text, space } from '../../design-system';
import { feedStore, usePosts, useSendState, type Post } from '../../features/feed/feed';
import { PostCard } from '../../features/feed/PostCard';
import { markFeedRefreshed, prefetchPosts, startFeedPrefetch } from '../../features/feed/prefetch';
import { useFollows } from '../../features/follows/follows';
import { useIdentity } from '../../features/identity/identityStore';
import { moderation, useModeration } from '../../features/moderation/moderation';
import { fg } from '../../features/net/activity';
import { useOnline } from '../../features/net/connectivity';
import { NodePill } from '../../features/node/NodePill';

const PAGE = 20;

/**
 * Feed (Fase 5c): posts de quem você segue + os seus, só em ordem cronológica — sem algoritmo.
 * Puxar para baixo lê o que há de novo de cada pessoa seguida (só o que veio depois do último já lido).
 * Com a rede ociosa, o app adianta: interações e autores dos posts na tela e logo abaixo, e posts novos a cada ~3 min.
 */
export default function FeedScreen() {
  const [tab, setTab] = useState<'following' | 'mine'>('following');
  const identity = useIdentity();
  const follows = useFollows();
  const send = useSendState();
  const [refreshing, setRefreshing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE);
  useModeration(); // silenciar/filtrar re-renderiza o feed
  const all = usePosts(() => (tab === 'mine' ? feedStore.byAuthor(identity.root ?? '', 500) : feedStore.feed(500)), [tab, identity.root]);
  const posts = all && tab === 'following' ? all.filter((p) => p.author === identity.root || !moderation.hides(p.author, p.text)) : all;
  const shown = posts?.slice(0, visible) ?? null;

  useEffect(() => setVisible(PAGE), [tab]);
  // O resultado do "puxar para atualizar" é um aviso passageiro: some depois de alguns segundos.
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), note.startsWith('Não deu') ? 8_000 : 3_000);
    return () => clearTimeout(t);
  }, [note]);
  useFocusEffect(useCallback(() => startFeedPrefetch(), []));

  // Adianta o que está no topo assim que a lista muda (abrir o app, post novo, troca de aba).
  const topKey = shown?.slice(0, 8).map((p) => p.hash).join(',');
  useEffect(() => {
    if (shown?.length) prefetchPosts(shown.slice(0, 8));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topKey]);

  // Rolando: adianta os posts perto da tela e mostra mais antes de chegar ao fim.
  const lastIdx = useRef(-1);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!posts || !shown?.length) return;
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const perPost = contentSize.height / shown.length;
    const idx = Math.max(0, Math.floor(contentOffset.y / Math.max(1, perPost)));
    if (idx !== lastIdx.current) {
      lastIdx.current = idx;
      const near = posts.slice(idx, idx + 6);
      prefetchPosts(near, { front: true });
    }
    const toEnd = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    if (toEnd < layoutMeasurement.height * 1.5 && visible < posts.length) {
      setVisible((v) => v + PAGE);
      prefetchPosts(posts.slice(visible, visible + PAGE));
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    setNote(null);
    setProgress(null);
    try {
      const r = await fg(feedStore.refresh((done, total) => setProgress({ done, total })));
      markFeedRefreshed();
      setNote(r.failed.length ? `Não deu para atualizar: ${r.failed.join(', ')}` : r.added ? `${r.added} post(s) novo(s)` : 'Nada novo');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
      setProgress(null);
    }
  };

  // Contagem regressiva até a próxima tentativa da fila (atualiza a cada segundo só enquanto há tentativa marcada).
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!send.retryAt || send.sending) return;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [send.retryAt, send.sending]);
  const retryIn = send.retryAt ? Math.max(0, Math.ceil((send.retryAt - now) / 1000)) : 0;
  const online = useOnline();

  return (
    <Screen
      withTabBar
      onScroll={onScroll}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      header={
        <>
          <ScreenHeader
            wordmark
            right={
              <>
                <NodePill />
                <IconButton icon="search" accessibilityLabel="Buscar" onPress={() => router.push('/search')} />
              </>
            }
          />
          <View style={{ paddingHorizontal: space[5], paddingBottom: space[3] }}>
            <SegmentedTabs
              value={tab}
              onChange={setTab}
              tabs={[
                { key: 'following', label: 'Seguindo' },
                { key: 'mine', label: 'Meus posts' },
              ]}
            />
          </View>
        </>
      }>
      {refreshing && progress && progress.total > 0 ? (
        <InlineLoader label={`lendo posts novos · ${progress.done} de ${progress.total} pessoa(s)`} />
      ) : note ? (
        <Text variant="caption" tone="muted" style={{ paddingHorizontal: space[2] }}>
          {note}
        </Text>
      ) : null}
      {send.pending > 0 ? (
        <Pressable onPress={() => feedStore.sendNow()} accessibilityRole="button" accessibilityHint="Tenta enviar agora">
          {send.sending ? (
            <InlineLoader label={`enviando ${send.pending} item(ns) para a rede…`} />
          ) : (
            <Text variant="caption" tone="muted" style={{ paddingHorizontal: space[2] }}>
              {send.pending} item(ns) na fila de envio
              {online === false
                ? ' · sem internet: vai assim que a conexão voltar'
                : send.lastError
                  ? retryIn > 0
                    ? ` · nova tentativa em ${retryIn} s · toque para tentar agora`
                    : ' · tentando de novo…'
                  : ''}
            </Text>
          )}
        </Pressable>
      ) : null}
      {shown === null ? (
        <NetLoader label="Abrindo o feed…" />
      ) : shown.length === 0 ? (
        refreshing ? (
          <NetLoader label="Buscando posts de quem você segue…" detail={progress ? `${progress.done} de ${progress.total} pessoa(s)` : undefined} />
        ) : (
          <Card>
            <Text variant="bodyStrong">{tab === 'mine' ? 'Você ainda não postou' : 'Nada por aqui ainda'}</Text>
            <Text variant="caption" tone="secondary">
              {tab === 'mine'
                ? 'Seus posts são públicos, assinados por você e guardados nos supernós responsáveis.'
                : follows.length
                  ? 'Puxe para baixo para buscar posts novos de quem você segue.'
                  : 'Siga pessoas (pela busca) para ver os posts delas aqui, em ordem cronológica.'}
            </Text>
            <Button label={tab === 'mine' ? 'Escrever um post' : 'Buscar pessoas'} variant="secondary" onPress={() => router.push(tab === 'mine' ? '/compose' : '/search')} />
          </Card>
        )
      ) : (
        <>
          {shown.map((p: Post) => (
            <PostCard key={`${p.author}:${p.seq}`} post={p} />
          ))}
          {posts && visible < posts.length ? <InlineLoader label="mais posts" /> : null}
        </>
      )}
    </Screen>
  );
}
