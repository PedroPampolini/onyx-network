import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { Button, Card, IconButton, Input, Screen, Text, space } from '../design-system';
import { moderation, useModeration } from '../features/moderation/moderation';

/** Silenciados e filtro de palavras (Fase 5e). Só neste aparelho; ninguém fica sabendo. */
export default function ModerationScreen() {
  const { muted, words } = useModeration();
  const [word, setWord] = useState('');

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Silenciados e filtros
          </Text>
        </View>
      }>
      <Card>
        <Text variant="label" tone="secondary">
          Pessoas silenciadas · {muted.length}
        </Text>
        {muted.length === 0 ? (
          <Text variant="caption" tone="muted">
            Ninguém. Para silenciar, abra o perfil da pessoa e toque em "Silenciar".
          </Text>
        ) : (
          muted.map((m) => (
            <View key={m.root} style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
              <Pressable style={{ flex: 1 }} onPress={() => router.push({ pathname: '/u/[author]', params: { author: m.root } })}>
                <Text numberOfLines={1}>{m.label}</Text>
              </Pressable>
              <Button label="Reativar" variant="ghost" onPress={() => moderation.unmute(m.root)} />
            </View>
          ))
        )}
      </Card>

      <Card>
        <Text variant="label" tone="secondary">
          Palavras filtradas · {words.length}
        </Text>
        <Text variant="caption" tone="muted">
          Posts e respostas com essas palavras somem do feed e das conversas. Acentos e maiúsculas não importam.
        </Text>
        <View style={{ flexDirection: 'row', gap: space[2], alignItems: 'flex-end' }}>
          <Input
            placeholder="palavra ou expressão"
            value={word}
            onChangeText={setWord}
            autoCapitalize="none"
            onSubmitEditing={() => {
              moderation.addWord(word);
              setWord('');
            }}
          />
          <Button
            label="Adicionar"
            variant="secondary"
            disabled={word.trim().length < 2}
            onPress={() => {
              moderation.addWord(word);
              setWord('');
            }}
          />
        </View>
        {words.map((w) => (
          <View key={w} style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
            <Text style={{ flex: 1 }}>{w}</Text>
            <Button label="Remover" variant="ghost" onPress={() => moderation.removeWord(w)} />
          </View>
        ))}
      </Card>

      <Text variant="caption" tone="muted">
        Isso vale só para você, neste aparelho. Não existe moderação central na rede: cada operador de supernó decide o
        que guarda, e o autor continua nos outros supernós.
      </Text>
    </Screen>
  );
}
