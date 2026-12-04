import type { ComponentRef, Ref } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { radius, space, typeScale } from '../tokens';
import { Text } from './Text';

type Props = TextInputProps & {
  ref?: Ref<ComponentRef<typeof TextInput>>;
  /** Rótulo visível acima do campo (também usado como rótulo acessível). */
  label?: string;
  /** Rótulo só para leitores de tela, quando não há rótulo visível. */
  accessibilityLabel?: string;
  shape?: 'pill' | 'box';
  mono?: boolean;
};

export function Input({ label, shape = 'pill', mono, style, ...rest }: Props) {
  const { color } = useTheme();
  return (
    <View style={{ gap: space[2], flexGrow: 1, flexShrink: 1 }}>
      {label ? (
        <Text variant="label" tone="secondary">
          {label}
        </Text>
      ) : null}
      <TextInput
        accessibilityLabel={rest.accessibilityLabel ?? label}
        placeholderTextColor={color.textMuted}
        selectionColor={color.text}
        {...rest}
        style={[
          mono ? typeScale.mono : typeScale.body,
          {
            minHeight: 48,
            paddingHorizontal: space[4],
            borderRadius: shape === 'pill' ? radius.pill : radius.md,
            borderWidth: 1,
            borderColor: color.borderStrong,
            backgroundColor: color.surface,
            color: color.text,
          },
          style,
        ]}
      />
    </View>
  );
}
