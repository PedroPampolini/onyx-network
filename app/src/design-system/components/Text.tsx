import { Text as RNText, type TextProps } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { typeScale, type TypeVariant } from '../tokens';

export type TextTone = 'default' | 'secondary' | 'muted' | 'inverse' | 'danger';

type Props = TextProps & { variant?: TypeVariant; tone?: TextTone };

export function Text({ variant = 'body', tone = 'default', style, ...rest }: Props) {
  const { color } = useTheme();
  const toneColor = {
    default: color.text,
    secondary: color.textSecondary,
    muted: color.textMuted,
    inverse: color.onPrimary,
    danger: color.danger,
  }[tone];
  return <RNText {...rest} style={[typeScale[variant], { color: toneColor }, style]} />;
}
