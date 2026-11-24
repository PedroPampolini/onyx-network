import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { View } from 'react-native';

import { Button, Card, IconButton, Pill, Screen, Text, space } from '../design-system';
import { nodeStore } from '../features/node/nodeStore';
import { useOnyxNode } from '../features/node/useOnyxNode';

const STATUS_COPY: Record<string, string> = {
  off: 'Desligado',
  starting: 'Conectando ao Tor…',
  publishing: 'Publicando / bootstrap…',
  ready: 'Nó ativo',
  stopping: 'Encerrando…',
  error: 'Erro',
};

/** Diagnóstico do nó: estado do Tor, endereço .onion e log. */
export default function LabScreen() {
  const node = useOnyxNode();
  const ready = node.state.status === 'ready';
  const busy = node.state.status === 'starting' || node.state.status === 'publishing';

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingHorizontal: space[4], paddingVertical: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <View>
            <Text variant="heading" accessibilityRole="header">
              Diagnóstico do nó
            </Text>
            <Text variant="caption" tone="muted">
              Tor · Onion Service · conexões
            </Text>
          </View>
        </View>
      }>
      {!node.available ? (
        <Card>
          <Text variant="heading">Módulo nativo indisponível</Text>
          <Text tone="secondary">O nó só roda em um development build Android (não no Expo Go nem na web).</Text>
        </Card>
      ) : (
        <>
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Pill label={STATUS_COPY[node.state.status] ?? node.state.status} dot dotActive={ready} />
              <Text variant="micro" tone="muted">
                tor {node.state.torVersion ?? '—'}
              </Text>
            </View>
            {node.state.detail ? (
              <Text variant="caption" tone="secondary">
                {node.state.detail}
              </Text>
            ) : null}
            {node.state.status === 'off' || node.state.status === 'error' ? (
              <Button label="Iniciar nó" icon="node" onPress={nodeStore.start} />
            ) : (
              <Button label="Parar nó" variant="secondary" onPress={nodeStore.stop} disabled={busy} />
            )}
          </Card>

          {node.state.onion ? (
            <Card>
              <Text variant="label" tone="secondary">
                Endereço deste aparelho
              </Text>
              <Text variant="mono" selectable>
                {node.state.onion}.onion
              </Text>
              <Button label="Copiar" icon="copy" variant="secondary" onPress={() => Clipboard.setStringAsync(`${node.state.onion}.onion`)} />
            </Card>
          ) : null}

          <Card>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text variant="label" tone="secondary">
                Log
              </Text>
              <IconButton
                icon="copy"
                size={36}
                variant="plain"
                accessibilityLabel="Copiar log"
                onPress={() =>
                  Clipboard.setStringAsync(node.log.map((l) => `${new Date(l.at).toLocaleTimeString()} ${l.line}`).join('\n'))
                }
              />
            </View>
            {node.log.slice(0, 60).map((l, i) => (
              <Text key={`${l.at}-${i}`} variant="mono" tone="muted">
                {new Date(l.at).toLocaleTimeString()} {l.line}
              </Text>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}
