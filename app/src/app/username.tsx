import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, View } from 'react-native';

import { Button, Card, Icon, IconButton, Screen, Text, radius, space, typeScale, useTheme } from '../design-system';
import { identityStore, useIdentity } from '../features/identity/identityStore';
import { useOnyxNode } from '../features/node/useOnyxNode';
import {
  USERNAME_RE,
  checkUsername,
  registerUsername,
  supernode,
  useSupernodeStatus,
} from '../features/supernode/supernode';
import { UsernameInput } from '../features/supernode/UsernameInput';

type Check = { state: 'idle' | 'checking' | 'ok' | 'bad' | 'error'; text?: string };

/** Escolha do @username: único, sem diferenciar maiúsculas e PERMANENTE. */
export default function UsernameScreen() {
  const { color } = useTheme();
  const identity = useIdentity();
  const node = useOnyxNode();
  const sn = useSupernodeStatus();
  const [value, setValue] = useState('');
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  const [busy, setBusy] = useState(false);
  const nodeReady = node.state.status === 'ready';
  const valid = USERNAME_RE.test(value);

  // Checagem de disponibilidade com atraso (evita uma chamada por tecla).
  useEffect(() => {
    if (!valid || !nodeReady || !supernode) {
      setCheck({ state: 'idle' });
      return;
    }
    setCheck({ state: 'checking' });
    let alive = true;
    const t = setTimeout(() => {
      checkUsername(value)
        .then((r) => alive && setCheck(r.available ? { state: 'ok' } : { state: 'bad', text: r.reason }))
        .catch((e) => alive && setCheck({ state: 'error', text: e.message }));
    }, 700);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [value, valid, nodeReady]);

  const register = () => {
    Alert.alert(
      `Registrar @${value}?`,
      `@${value} será seu para sempre: o username NÃO pode ser alterado depois.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Registrar',
          onPress: async () => {
            setBusy(true);
            try {
              await registerUsername(value, identity.root!);
              identityStore.refresh();
              router.back();
            } catch (e) {
              setCheck({ state: 'error', text: e instanceof Error ? e.message : String(e) });
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
      <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
      <Text variant="heading" accessibilityRole="header">
        Seu @username
      </Text>
    </View>
  );

  if (identity.username) {
    return (
      <Screen header={header}>
        <Card>
          <Text variant="title">@{identity.username}</Text>
          <Text tone="secondary">Este é o seu username. Ele é permanente e não pode ser alterado.</Text>
        </Card>
      </Screen>
    );
  }

  const statusLine =
    !supernode
      ? 'Supernó não configurado neste build.'
      : !nodeReady
        ? 'Aguardando o seu nó conectar à rede Tor…'
        : check.state === 'checking'
          ? 'Verificando disponibilidade…'
          : check.state === 'ok'
            ? 'Disponível'
            : check.state === 'bad'
              ? `Indisponível: ${check.text}`
              : check.state === 'error'
                ? check.text
                : value && !valid
                  ? 'Use de 3 a 20 caracteres: letras, números e _'
                  : sn === 'connecting'
                    ? 'Conectando ao supernó…'
                    : ' ';

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen header={header}>
        <Card>
          <Text variant="bodyStrong">É assim que as pessoas vão te encontrar.</Text>
          <Text variant="caption" tone="secondary">
            Único na rede e sem diferença entre maiúsculas e minúsculas. Depois de registrado,{' '}
            <Text variant="caption" style={{ fontFamily: 'Inter_600SemiBold' }}>
              não pode ser alterado
            </Text>
            .
          </Text>
        </Card>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            minHeight: 56,
            paddingHorizontal: space[4],
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: check.state === 'ok' ? color.primary : color.borderStrong,
            backgroundColor: color.surface,
          }}>
          <Text variant="heading" tone="muted">
            @
          </Text>
          <UsernameInput
            accessibilityLabel="Username"
            value={value}
            onChangeValue={setValue}
            placeholder="seunome"
            style={[typeScale.heading, { paddingVertical: space[3] }]}
            autoFocus
          />
          {check.state === 'ok' ? <Icon name="check" size={20} /> : null}
        </View>

        <Text variant="caption" tone={check.state === 'bad' || check.state === 'error' ? 'danger' : 'muted'}>
          {statusLine}
        </Text>

        <Button
          label={value ? `Registrar @${value}` : 'Registrar'}
          onPress={register}
          loading={busy}
          disabled={check.state !== 'ok' || busy}
        />
        {sn === 'offline' ? (
          <Text variant="caption" tone="muted">
            O supernó está offline agora. Você pode continuar usando o app (QR code funciona normalmente) e registrar
            depois.
          </Text>
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}
