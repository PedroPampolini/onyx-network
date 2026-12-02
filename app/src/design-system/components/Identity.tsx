import { Image, View } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { radius, space } from '../tokens';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

type AvatarProps = { name: string; size?: number; inverted?: boolean; online?: boolean; /** Foto (data URI); sem ela, iniciais. */ uri?: string | null };

/** Avatar com foto ou iniciais. `inverted` = disco claro (dá variedade no feed). */
export function Avatar({ name, size = 40, inverted, online, uri }: AvatarProps) {
  const { color } = useTheme();
  const initials = name
    .replace('@', '')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <View
      accessibilityLabel={`Avatar de ${name}`}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: inverted ? color.primary : color.surfaceRaised,
        borderWidth: inverted ? 0 : 1,
        borderColor: color.borderStrong,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      {uri ? (
        <Image source={{ uri }} accessibilityIgnoresInvertColors style={{ width: size, height: size, borderRadius: size / 2 }} />
      ) : (
        <Text variant="label" style={{ fontFamily: 'SpaceGrotesk_600SemiBold', color: inverted ? color.onPrimary : color.text }}>
          {initials}
        </Text>
      )}
      {online ? (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: size * 0.26,
            height: size * 0.26,
            borderRadius: size,
            backgroundColor: color.live,
            borderWidth: 2,
            borderColor: color.background,
          }}
        />
      ) : null}
    </View>
  );
}

/** Ponto "vivo" com brilho — nó ativo, online. */
export function StatusDot({ active = true, size = 7 }: { active?: boolean; size?: number }) {
  const { color } = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size,
        backgroundColor: active ? color.live : color.textMuted,
        shadowColor: color.live,
        shadowOpacity: active ? 0.9 : 0,
        shadowRadius: 6,
        elevation: active ? 4 : 0,
      }}
    />
  );
}

type PillProps = { label: string; icon?: IconName; dot?: boolean; dotActive?: boolean; size?: 'sm' | 'md' };

/** Etiqueta em pílula: "Nó ativo", "assinado", estados técnicos. */
export function Pill({ label, icon, dot, dotActive = true, size = 'md' }: PillProps) {
  const { color } = useTheme();
  const h = size === 'sm' ? 24 : 32;
  return (
    <View
      style={{
        height: h,
        paddingHorizontal: size === 'sm' ? space[2] : space[3],
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: color.borderStrong,
        backgroundColor: color.surface,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
      }}>
      {dot ? <StatusDot active={dotActive} /> : null}
      {icon ? <Icon name={icon} size={12} color={color.textSecondary} strokeWidth={2} /> : null}
      <Text variant={size === 'sm' ? 'micro' : 'caption'} tone="secondary">
        {label}
      </Text>
    </View>
  );
}
