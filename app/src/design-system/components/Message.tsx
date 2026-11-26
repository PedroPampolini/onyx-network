import { View } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { radius, space } from '../tokens';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/**
 * Estados de entrega — refletem SOMENTE o que o app conseguiu verificar
 * (ver docs/decisions/0006-mensagens-offline.md).
 */
export type DeliveryState = 'sending' | 'queued' | 'sent' | 'stored' | 'delivered' | 'read' | 'failed';

const deliveryCopy: Record<DeliveryState, { label: string; icon?: IconName }> = {
  sending: { label: 'enviando…' },
  queued: { label: 'na fila · nova tentativa automática' },
  sent: { label: 'enviada', icon: 'check' },
  stored: { label: 'guardada para entrega', icon: 'mailbox' },
  delivered: { label: 'entregue', icon: 'checks' },
  read: { label: 'lida', icon: 'checks' },
  failed: { label: 'falhou' },
};

type Props = {
  text: string;
  direction: 'in' | 'out';
  time?: string;
  state?: DeliveryState;
  /** Texto extra técnico, ex.: "RTT 2.4 s" ou "3 mailboxes". */
  meta?: string;
};

export function MessageBubble({ text, direction, time, state, meta }: Props) {
  const { color } = useTheme();
  const out = direction === 'out';
  const d = state ? deliveryCopy[state] : undefined;
  const parts = [time, d?.label, meta].filter(Boolean).join(' · ');

  return (
    <View style={{ alignSelf: out ? 'flex-end' : 'flex-start', maxWidth: '80%', gap: space[1] }}>
      <View
        style={{
          backgroundColor: out ? color.bubbleOut : color.bubbleIn,
          borderWidth: out ? 0 : 1,
          borderColor: color.border,
          borderRadius: radius.lg,
          borderBottomRightRadius: out ? 6 : radius.lg,
          borderBottomLeftRadius: out ? radius.lg : 6,
          paddingHorizontal: 14,
          paddingVertical: space[3],
        }}>
        <Text style={{ color: out ? color.onBubbleOut : color.text }}>{text}</Text>
      </View>
      {parts ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: out ? 'flex-end' : 'flex-start', paddingHorizontal: 6 }}>
          <Text variant="micro" tone={state === 'failed' ? 'danger' : 'muted'}>
            {parts}
          </Text>
          {d?.icon ? <Icon name={d.icon} size={14} color={color.textMuted} strokeWidth={1.8} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** Aviso centralizado na conversa (ex.: "Criptografia ponta a ponta"). */
export function SystemNotice({ text, icon = 'lock' }: { text: string; icon?: IconName }) {
  const { color } = useTheme();
  return (
    <View
      style={{
        alignSelf: 'center',
        flexDirection: 'row',
        alignItems: 'center',
        gap: space[2],
        borderWidth: 1,
        borderColor: color.border,
        borderRadius: radius.pill,
        paddingHorizontal: space[3],
        paddingVertical: 6,
      }}>
      <Icon name={icon} size={12} color={color.textMuted} strokeWidth={2} />
      <Text variant="micro" tone="muted">
        {text}
      </Text>
    </View>
  );
}
