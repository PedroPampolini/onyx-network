import { router } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';

import { Button, Card, IconButton, Pill, Screen, ScreenHeader, SegmentedTabs, Text, space } from '../../design-system';
import { feedStore, usePosts } from '../../features/feed/feed';
import { PostCard } from '../../features/feed/PostCard';
import { useFollows } from '../../features/follows/follows';
import { useIdentity } from '../../features/identity/identityStore';
import { moderation, useModeration } from '../../features/moderation/moderation';
import { useOnyxNode } from '../../features/node/useOnyxNode';

/**
 * Feed (Fase 5c): posts de quem você segue + os seus, só em ordem cronológica — sem algoritmo.
 * Puxar para baixo lê o que há de novo de cada pessoa seguida (só o que veio depois do último já lido).
 */
export default function FeedScreen() {
  const [tab, setTab] = useState<'following' | 'mine'>('following');
  const node = useOnyxNode();
  const identity = useIdentity();
  const follows = useFollows();
  const nodeActive = node.state.status === 'ready';
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useModeration(); // silenciar/filtrar re-renderiza o feed
  const all = usePosts(() => (tab === 'mine' ? feedStore.byAuthor(identity.root ?? '') : feedStore.feed()), [tab, identity.root]);
  const posts = all && tab === 'following' ? all.filter((p) => p.author === identity.root || !moderation.hides(p.author, p.text)) : all;

  const refresh = async () => {
    setRefreshing(true);
    setNote(null);
    try {
      const r = await feedStore.refresh();
      setNote(r.failed.length ? `Não deu para atualizar: ${r.failed.join(', ')}` : r.added ? `${r.added} post(s) novo(s)` : 'Nada novo');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Screen
      withTabBar
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      header={
        <>
          <ScreenHeader
            wordmark
            right={
              <>
                <Pill label={nodeActive ? 'Nó ativo' : 'Nó offline'} dot dotActive={nodeActive} />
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
      {note ? (
        <Text variant="caption" tone="muted" style={{ paddingHorizontal: space[2] }}>
          {note}
        </Text>
      ) : null}
      {posts === null ? (
        <Text variant="caption" tone="muted">
          Carregando…
        </Text>
      ) : posts.length === 0 ? (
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
      ) : (
        posts.map((p) => <PostCard key={`${p.author}:${p.seq}`} post={p} />)
      )}
    </Screen>
  );
}
