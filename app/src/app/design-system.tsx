import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import {
  Avatar,
  Button,
  Card,
  GridPlaceholder,
  Icon,
  IconButton,
  Input,
  MessageBubble,
  Pill,
  Screen,
  StatusDot,
  SystemNotice,
  Text,
  neutral,
  space,
  typeScale,
  useTheme,
  type IconName,
  type TypeVariant,
} from '../design-system';

const ICONS: IconName[] = ['home', 'search', 'plus', 'chat', 'user', 'heart', 'repost', 'shield', 'lock', 'back', 'send', 'check', 'checks', 'mailbox', 'node', 'copy', 'sun', 'moon', 'trash'];

/** Catálogo vivo do design system Obsidian — útil para revisar claro/escuro. */
export default function DesignSystemScreen() {
  const { color } = useTheme();
  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Obsidian · Design system
          </Text>
        </View>
      }>
      <Section title="Cores do tema">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
          {Object.entries(color).map(([k, v]) => (
            <View key={k} style={{ width: 100, gap: 4 }}>
              <View style={{ height: 36, borderRadius: 10, backgroundColor: v, borderWidth: 1, borderColor: color.border }} />
              <Text variant="micro" tone="muted">
                {k}
              </Text>
            </View>
          ))}
        </View>
      </Section>

      <Section title="Escala neutra">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {Object.values(neutral).map((v) => (
            <View key={v} style={{ width: 18, height: 28, backgroundColor: v }} />
          ))}
        </View>
      </Section>

      <Section title="Tipografia">
        {(Object.keys(typeScale) as TypeVariant[]).map((v) => (
          <Text key={v} variant={v}>
            {v} — Rede livre sobre Tor
          </Text>
        ))}
      </Section>

      <Section title="Botões">
        <Button label="Primário" icon="send" />
        <Button label="Secundário" variant="secondary" />
        <Button label="Fantasma" variant="ghost" />
        <Button label="Desabilitado" disabled />
        <View style={{ flexDirection: 'row', gap: space[2] }}>
          <IconButton icon="search" accessibilityLabel="outline" />
          <IconButton icon="plus" variant="solid" accessibilityLabel="solid" />
          <IconButton icon="home" variant="active" accessibilityLabel="active" />
          <IconButton icon="heart" variant="plain" accessibilityLabel="plain" />
        </View>
      </Section>

      <Section title="Identidade e estado">
        <View style={{ flexDirection: 'row', gap: space[3], alignItems: 'center' }}>
          <Avatar name="Lia Martins" online />
          <Avatar name="Marcos" inverted />
          <StatusDot />
          <StatusDot active={false} />
        </View>
        <View style={{ flexDirection: 'row', gap: space[2], flexWrap: 'wrap' }}>
          <Pill label="Nó ativo" dot />
          <Pill label="Nó offline" dot dotActive={false} />
          <Pill label="assinado" icon="shield" size="sm" />
        </View>
      </Section>

      <Section title="Entrada">
        <Input label="Username" placeholder="@pedro" />
        <Input accessibilityLabel="Endereço" placeholder="xxxxxxxx.onion" mono shape="box" />
      </Section>

      <Section title="Mensagens">
        <SystemNotice text="Criptografia ponta a ponta · chave verificada" />
        <MessageBubble direction="in" text="Consegue me ver pelo @lia agora?" time="09:41" />
        <MessageBubble direction="out" text="Sim! A assinatura bateu." time="09:42" state="delivered" />
        <MessageBubble direction="out" text="Te mando o resto depois." time="09:58" state="stored" meta="3 mailboxes" />
        <MessageBubble direction="out" text="Teste" time="10:01" state="failed" />
      </Section>

      <Section title="Mídia">
        <GridPlaceholder height={120} />
      </Section>

      <Section title="Ícones">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[4] }}>
          {ICONS.map((n) => (
            <View key={n} style={{ alignItems: 'center', gap: 4, width: 56 }}>
              <Icon name={n} />
              <Text variant="micro" tone="muted">
                {n}
              </Text>
            </View>
          ))}
        </View>
      </Section>
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <Text variant="label" tone="secondary">
        {title}
      </Text>
      {children}
    </Card>
  );
}
