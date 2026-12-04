import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, type TextInput } from 'react-native';

import { Button, Card, Input, Screen, ScreenHeader, Text, useTheme } from '../../design-system';
import { feedStore } from '../../features/feed/feed';
import { useOnyxNode } from '../../features/node/useOnyxNode';
import { useMyProfile } from '../../features/profile/profileStore';

const MAX = 2000;

/** Publicar (Fase 5c): post de texto, público, assinado por você e guardado nos supernós responsáveis. */
export default function ComposeScreen() {
  const { color } = useTheme();
  const node = useOnyxNode();
  const { profile } = useMyProfile();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = node.state.status === 'ready';
  const trimmed = text.trim();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const canWrite = !!profile;

  // Ao abrir a aba (o "+"), o campo já vem focado e o teclado sobe. A aba fica montada, então é a cada foco.
  useFocusEffect(
    useCallback(() => {
      if (!canWrite) return;
      const t = setTimeout(() => input.current?.focus(), 150);
      return () => {
        clearTimeout(t);
        input.current?.blur();
      };
    }, [canWrite]),
  );

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      await feedStore.publish(trimmed);
      setText('');
      router.navigate('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen withTabBar header={<ScreenHeader title="Publicar" />}>
        {!profile ? (
          <Card>
            <Text variant="bodyStrong">Crie seu perfil público antes</Text>
            <Text variant="caption" tone="secondary">
              Quem te segue vê seus posts junto com o seu nome#tag e a sua foto.
            </Text>
            <Button label="Criar perfil" variant="secondary" onPress={() => router.push('/profile-edit')} />
          </Card>
        ) : null}
        <Card>
          <Input
            ref={input}
            placeholder="O que você quer contar?"
            value={text}
            onChangeText={setText}
            maxLength={MAX}
            multiline
            shape="box"
            style={{ minHeight: 140, textAlignVertical: 'top' }}
          />
          <Text variant="micro" tone={trimmed.length > MAX - 100 ? 'danger' : 'muted'}>
            {trimmed.length}/{MAX}
          </Text>
          <Text variant="caption" tone="secondary">
            Público: qualquer pessoa pode ler e copiar. Dá para apagar depois, mas quem já viu pode ter guardado.
          </Text>
          {error ? (
            <Text variant="caption" tone="danger">
              {error}
            </Text>
          ) : null}
          {!ready ? (
            <Text variant="caption" tone="muted">
              Aguardando o seu nó conectar à rede Tor…
            </Text>
          ) : null}
          <Button label={busy ? 'Assinando…' : 'Publicar'} disabled={!trimmed || busy || !ready || !profile} onPress={publish} />
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}
