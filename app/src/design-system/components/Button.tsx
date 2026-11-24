import { ActivityIndicator, Pressable, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { radius, space, typeScale } from '../tokens';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

type Variant = 'primary' | 'secondary' | 'ghost';

type ButtonProps = Omit<PressableProps, 'style'> & {
  label: string;
  variant?: Variant;
  icon?: IconName;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Button({ label, variant = 'primary', icon, loading, disabled, style, ...rest }: ButtonProps) {
  const { color } = useTheme();
  const bg = variant === 'primary' ? color.primary : variant === 'secondary' ? color.surface : 'transparent';
  const fg = variant === 'primary' ? color.onPrimary : color.text;
  const border = variant === 'secondary' ? color.borderStrong : 'transparent';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, busy: !!loading }}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: bg, borderColor: border, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 },
        style,
      ]}
      {...rest}>
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.row}>
          {icon ? <Icon name={icon} size={18} color={fg} /> : null}
          <Text style={[typeScale.bodyStrong, { color: fg }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

type IconButtonProps = Omit<PressableProps, 'style'> & {
  icon: IconName;
  /** Obrigatório: botões só com ícone precisam de rótulo acessível. */
  accessibilityLabel: string;
  variant?: 'outline' | 'solid' | 'plain' | 'active';
  size?: number;
  style?: StyleProp<ViewStyle>;
};

export function IconButton({ icon, variant = 'outline', size = 44, style, ...rest }: IconButtonProps) {
  const { color } = useTheme();
  const bg = { outline: color.surface, solid: color.primary, plain: 'transparent', active: color.surfaceRaised }[variant];
  const fg = variant === 'solid' ? color.onPrimary : variant === 'plain' ? color.textMuted : color.text;
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={Math.max(0, (44 - size) / 2)}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: radius.pill,
          backgroundColor: bg,
          borderWidth: variant === 'outline' ? StyleSheet.hairlineWidth * 2 : 0,
          borderColor: color.borderStrong,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.7 : 1,
        },
        style,
      ]}
      {...rest}>
      <Icon name={icon} size={Math.round(size * 0.42)} color={fg} strokeWidth={variant === 'solid' ? 2 : 1.6} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 48,
    paddingHorizontal: space[5],
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
});
