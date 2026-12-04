import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';

import { Button, IconButton, Input, Screen, Text, space, useTheme } from '../../design-system';
import { identityStore } from '../../features/identity/identityStore';

export default function RestoreIdentityScreen() {
  const { color } = useTheme();
  const [name, setName] = useState('');
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = phrase.trim() ? phrase.trim().split(/\s+/).length : 0;

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await identityStore.restore(phrase, name); // o guard do layout leva para o app
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen
        header={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
            <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
            <Text variant="heading" accessibilityRole="header">
              Restaurar identidade
            </Text>
          </View>
        }>
        <Input label="Nome de exibição" value={name} onChangeText={setName} maxLength={40} />
        <Input
          label={`Frase de recuperação (${count}/24)`}
          placeholder="palavra1 palavra2 …"
          value={phrase}
          onChangeText={setPhrase}
          multiline
          shape="box"
          autoCapitalize="none"
          autoCorrect={false}
          style={{ minHeight: 140, paddingTop: space[3], textAlignVertical: 'top' }}
        />
        <Text variant="caption" tone="muted">
          Sua identidade e o seu endereço voltam iguais. Depois, o celular busca na rede o seu perfil e nome#tag, os
          contatos, quem você segue e os seus posts. As conversas antigas não voltam.
        </Text>
        <Text variant="caption" tone="danger">
          Se esta frase ainda estiver em outro celular, apague o app de lá: os dois usariam o mesmo endereço e as
          mensagens poderiam ir para o aparelho errado.
        </Text>
        {error ? (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        ) : null}
        <Button label="Restaurar" onPress={restore} loading={busy} disabled={count !== 24 || !name.trim()} />
      </Screen>
    </KeyboardAvoidingView>
  );
}
