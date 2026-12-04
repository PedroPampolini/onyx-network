import { useEffect } from 'react';
import { View } from 'react-native';

import { Button, Card, Icon, InlineLoader, NetLoader, Screen, Text, space, useTheme } from '../design-system';
import { recovery, stepDone, useRecovery, type Step, type StepId } from '../features/identity/recovery';
import { useOnyxNode } from '../features/node/useOnyxNode';

const LABELS: Record<StepId, string> = {
  backup: 'Contatos e quem você segue',
  profile: 'Perfil público e nome#tag',
  posts: 'Seus posts, curtidas e respostas',
};
const ORDER: StepId[] = ['backup', 'profile', 'posts'];

/**
 * Depois de restaurar a frase: mostra o que está sendo trazido da rede, etapa por etapa. Abre o app sozinho quando
 * tudo termina; "Continuar sem esperar" entra antes (o que faltar continua por trás).
 */
export default function RecoveringScreen() {
  const { color } = useTheme();
  const node = useOnyxNode();
  const { steps } = useRecovery();

  const st = node.state.status;
  const tor: Step =
    st === 'ready'
      ? { status: 'ok', detail: 'conectado' }
      : st === 'error'
        ? { status: 'fail', detail: node.state.detail ?? 'erro no nó' }
        : { status: 'run', detail: node.state.detail ?? (st === 'publishing' ? 'publicando o seu endereço' : 'iniciando o Tor') };
  const all: { label: string; step: Step }[] = [
    { label: 'Conectando à rede Tor', step: tor },
    ...ORDER.map((id) => ({ label: LABELS[id], step: steps[id] })),
  ];
  const done = all.every((x) => stepDone(x.step));
  const current = Math.max(0, all.findIndex((x) => !stepDone(x.step)));

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => recovery.finish(), 1_500);
    return () => clearTimeout(t);
  }, [done]);

  return (
    <Screen>
      <View style={{ gap: space[4], paddingTop: space[8] }}>
        <Text variant="title" accessibilityRole="header">
          {done ? 'Conta recuperada' : 'Recuperando sua conta'}
        </Text>
        <Text tone="secondary">
          Sua identidade já voltou. Agora o celular busca na rede, pelo Tor, o que é seu. Isso pode levar alguns minutos.
        </Text>

        <NetLoader steps={all.map((x) => x.label)} step={done ? all.length : current} label={done ? 'Tudo pronto' : undefined} />

        <Card style={{ gap: space[3] }}>
          {all.map(({ label, step }) => (
            <StepRow key={label} label={label} step={step} />
          ))}
        </Card>

        <Card style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <Icon name="lock" size={18} color={color.textSecondary} />
          <Text variant="caption" tone="secondary" style={{ flex: 1 }}>
            As conversas antigas não voltam: o histórico fica só no aparelho em que foi escrito. Mensagens que estavam
            esperando por você chegam normalmente.
          </Text>
        </Card>

        <Button
          label={done ? 'Abrir o Onyx' : 'Continuar sem esperar'}
          variant={done ? 'primary' : 'secondary'}
          onPress={() => recovery.finish()}
        />
        {!done ? (
          <Text variant="caption" tone="muted">
            Se continuar agora, o que faltar continua sendo trazido em segundo plano.
          </Text>
        ) : null}
      </View>
    </Screen>
  );
}

function StepRow({ label, step }: { label: string; step: Step }) {
  const { color } = useTheme();
  const icon = step.status === 'ok' ? 'check' : null;
  const tone = step.status === 'fail' ? 'danger' : step.status === 'wait' ? 'muted' : 'secondary';
  const status =
    step.status === 'wait'
      ? 'aguardando'
      : step.status === 'run'
        ? null
        : step.detail ?? (step.status === 'ok' ? 'pronto' : step.status === 'none' ? 'nada para trazer' : 'falhou');
  return (
    <View style={{ flexDirection: 'row', gap: space[3], alignItems: 'flex-start' }}>
      <View style={{ width: 20, alignItems: 'center', paddingTop: 2 }}>
        {icon ? (
          <Icon name={icon} size={18} color={color.text} />
        ) : (
          <Text variant="caption" tone={tone}>
            {step.status === 'none' ? '–' : step.status === 'fail' ? '!' : '·'}
          </Text>
        )}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyStrong" tone={step.status === 'wait' ? 'muted' : 'default'}>
          {label}
        </Text>
        {step.status === 'run' ? (
          <InlineLoader label={step.detail ?? 'buscando…'} />
        ) : (
          <Text variant="caption" tone={tone}>
            {status}
          </Text>
        )}
      </View>
    </View>
  );
}
