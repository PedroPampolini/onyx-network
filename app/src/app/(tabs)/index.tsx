import { useState } from 'react';
import { View } from 'react-native';

import {
  Avatar,
  Card,
  GridPlaceholder,
  IconButton,
  Pill,
  Screen,
  ScreenHeader,
  SegmentedTabs,
  Text,
  space,
  useTheme,
} from '../../design-system';
import { useOnyxNode } from '../../features/node/useOnyxNode';

/**
 * Feed — PRÉVIA DE DESIGN. Os posts abaixo são dados de exemplo;
 * publicações reais entram na Fase 5.
 */
const SAMPLE_POSTS = [
  {
    id: '1',
    name: 'Lia Martins',
    handle: '@lia',
    when: '12 min',
    text: 'Primeiro post saindo direto do meu celular, sem servidor no meio. Estranho e bonito ao mesmo tempo.',
    image: true,
    signed: true,
  },
  {
    id: '2',
    name: 'Marcos',
    handle: '@marcos',
    when: '1 h · via cache',
    text: 'Deixei meu nó rodando no PC de casa. Agora guardo mensagens dos meus amigos enquanto eles dormem.',
    inverted: true,
  },
];

export default function FeedScreen() {
  const [tab, setTab] = useState<'following' | 'discover'>('following');
  const node = useOnyxNode();
  const nodeActive = node.state.status === 'ready';

  return (
    <Screen
      withTabBar
      header={
        <>
          <ScreenHeader
            wordmark
            right={
              <>
                <Pill label={nodeActive ? 'Nó ativo' : 'Nó offline'} dot dotActive={nodeActive} />
                <IconButton icon="search" accessibilityLabel="Buscar" />
              </>
            }
          />
          <View style={{ paddingHorizontal: space[5], paddingBottom: space[3] }}>
            <SegmentedTabs
              value={tab}
              onChange={setTab}
              tabs={[
                { key: 'following', label: 'Seguindo' },
                { key: 'discover', label: 'Descobrir' },
              ]}
            />
          </View>
        </>
      }>
      <Text variant="micro" tone="muted" style={{ paddingHorizontal: space[2] }}>
        PRÉVIA DE DESIGN · posts de exemplo
      </Text>
      {SAMPLE_POSTS.map((p) => (
        <PostCard key={p.id} {...p} />
      ))}
    </Screen>
  );
}

function PostCard(p: (typeof SAMPLE_POSTS)[number]) {
  const { color } = useTheme();
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
        <Avatar name={p.name} inverted={p.inverted} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">{p.name}</Text>
          <Text variant="caption" tone="muted">
            {p.handle} · {p.when}
          </Text>
        </View>
        {p.signed ? <Pill size="sm" icon="shield" label="assinado" /> : null}
      </View>
      <Text style={{ color: color.text }}>{p.text}</Text>
      {p.image ? <GridPlaceholder /> : null}
      <View style={{ flexDirection: 'row', gap: space[2] }}>
        <IconButton icon="heart" accessibilityLabel="Curtir" size={36} variant="plain" />
        <IconButton icon="chat" accessibilityLabel="Comentar" size={36} variant="plain" />
        <IconButton icon="repost" accessibilityLabel="Repostar" size={36} variant="plain" />
      </View>
    </Card>
  );
}
