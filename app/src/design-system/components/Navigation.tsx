import type { BottomTabBarProps } from 'expo-router/tabs';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../ThemeProvider';
import { radius, space } from '../tokens';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** Abas em texto com sublinhado ("Seguindo / Descobrir"). */
export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  const { color } = useTheme();
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: space[6] }}>
      {tabs.map((t) => {
        const active = t.key === value;
        return (
          <Pressable
            key={t.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(t.key)}
            style={{ paddingVertical: space[2], borderBottomWidth: 1, borderBottomColor: active ? color.text : 'transparent' }}>
            <Text variant="heading" style={{ fontSize: 15 }} tone={active ? 'default' : 'muted'}>
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Ícone por rota de aba. A rota "compose" vira o botão central de ação. */
const TAB_ICONS: Record<string, { icon: IconName; label: string }> = {
  index: { icon: 'home', label: 'Início' },
  search: { icon: 'search', label: 'Buscar' },
  compose: { icon: 'plus', label: 'Nova publicação' },
  messages: { icon: 'chat', label: 'Mensagens' },
  profile: { icon: 'user', label: 'Perfil' },
};

/** Barra de navegação flutuante em pílula (assinatura visual do Obsidian). */
export function FloatingTabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(insets.bottom, space[3]) + space[2], alignItems: 'center' }}>
      <View
        style={{
          flexDirection: 'row',
          gap: 6,
          padding: space[2],
          borderRadius: radius.pill,
          backgroundColor: color.overlay,
          borderWidth: 1,
          borderColor: color.borderStrong,
          shadowColor: '#000',
          shadowOpacity: 0.6,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 12 },
          elevation: 12,
        }}>
        {state.routes.map((route, index) => {
          const meta = TAB_ICONS[route.name];
          if (!meta) return null;
          const focused = state.index === index;
          const isAction = route.name === 'compose';
          const bg = isAction ? color.primary : focused ? color.surfaceRaised : 'transparent';
          const fg = isAction ? color.onPrimary : focused ? color.text : color.textMuted;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={meta.label}
              accessibilityState={{ selected: focused }}
              onPress={() => {
                const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (!focused && !event.defaultPrevented) navigateToTab(route.key);
              }}
              style={({ pressed }) => ({
                width: 48,
                height: 48,
                borderRadius: radius.pill,
                backgroundColor: bg,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.7 : 1,
              })}>
              <Icon name={meta.icon} size={20} color={fg} strokeWidth={isAction ? 2 : 1.6} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Cabeçalho de tela com wordmark ou título + ações à direita. */
export function ScreenHeader({ title, wordmark, right }: { title?: string; wordmark?: boolean; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space[5], paddingTop: space[4], paddingBottom: space[4] }}>
      {wordmark ? (
        <Text variant="wordmark" accessibilityRole="header">
          ONYX
        </Text>
      ) : (
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>{right}</View>
    </View>
  );
}
