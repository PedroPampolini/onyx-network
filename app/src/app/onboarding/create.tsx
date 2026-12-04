import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';

import { Button, Card, IconButton, Input, Screen, Text, radius, space, useTheme } from '../../design-system';
import { identityStore } from '../../features/identity/identityStore';

type Step = 'name' | 'words' | 'confirm';

/** Sorteia 3 posições distintas (1..24) para conferir se a frase foi anotada. */
function pickPositions(): number[] {
  const all = Array.from({ length: 24 }, (_, i) => i);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, 3).sort((a, b) => a - b);
}

export default function CreateIdentityScreen() {
  const { color } = useTheme();
  const [step, setStep] = useState<Step>('name');
  const [name, setName] = useState('');
  const [words, setWords] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const positions = useMemo(pickPositions, [words]);
  const [answers, setAnswers] = useState<Record<number, string>>({});

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setWords(await identityStore.create(name));
      setStep('words');
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = () => {
    const ok = positions.every((p) => (answers[p] ?? '').trim().toLowerCase() === words[p]);
    if (!ok) {
      setError('Alguma palavra não confere. Confira sua anotação.');
      return;
    }
    setWords([]); // não manter a frase em memória além do necessário
    identityStore.confirmCreated(); // o guard do layout leva para o app
  };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
      <IconButton
        icon="back"
        accessibilityLabel="Voltar"
        onPress={() => (step === 'confirm' ? setStep('words') : router.back())}
      />
      <Text variant="heading" accessibilityRole="header">
        {step === 'name' ? 'Criar identidade' : step === 'words' ? 'Sua frase de recuperação' : 'Confirme a frase'}
      </Text>
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen header={header}>
        {step === 'name' ? (
          <>
            <Input label="Nome de exibição" placeholder="Como os contatos vão te ver" value={name} onChangeText={setName} maxLength={40} autoFocus />
            <Text variant="caption" tone="muted">
              Você pode mudar o nome depois. O perfil público (nome#tag, foto e bio) você cria quando quiser.
            </Text>
            <Button label="Gerar identidade" onPress={create} loading={busy} disabled={!name.trim()} />
          </>
        ) : null}

        {step === 'words' ? (
          <>
            <Card>
              <Text variant="bodyStrong">Anote estas 24 palavras em papel, na ordem.</Text>
              <Text variant="caption" tone="secondary">
                Não tire print nem guarde em nuvem.
              </Text>
              <Text variant="caption" tone="danger">
                Guarde com cuidado: se perder a frase, ninguém (nem o Onyx) consegue recuperar sua conta. E quem tiver
                estas palavras assume o seu perfil, o seu nome#tag e o seu endereço.
              </Text>
              <Text variant="caption" tone="secondary">
                Com ela você recupera a conta e os contatos em outro celular (os contatos ficam num backup cifrado nos
                supernós da rede, que só esta frase abre).
              </Text>
            </Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
              {words.map((w, i) => (
                <View
                  key={i}
                  style={{
                    width: '31.5%',
                    flexDirection: 'row',
                    gap: 6,
                    paddingVertical: space[2],
                    paddingHorizontal: space[3],
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: color.border,
                    backgroundColor: color.surface,
                  }}>
                  <Text variant="micro" tone="muted" style={{ width: 18 }}>
                    {i + 1}
                  </Text>
                  <Text variant="label">{w}</Text>
                </View>
              ))}
            </View>
            <Button
              label="Já anotei"
              onPress={() => {
                setAnswers({});
                setError(null);
                setStep('confirm');
              }}
            />
          </>
        ) : null}

        {step === 'confirm' ? (
          <>
            <Text tone="secondary">Digite as palavras pedidas para confirmar que a frase foi anotada.</Text>
            {positions.map((p) => (
              <Input
                key={p}
                label={`Palavra nº ${p + 1}`}
                value={answers[p] ?? ''}
                onChangeText={(t) => setAnswers((a) => ({ ...a, [p]: t }))}
                autoCapitalize="none"
                autoCorrect={false}
              />
            ))}
            <Button label="Confirmar e entrar" onPress={confirm} />
          </>
        ) : null}

        {error ? (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        ) : null}
      </Screen>
    </KeyboardAvoidingView>
  );
}
