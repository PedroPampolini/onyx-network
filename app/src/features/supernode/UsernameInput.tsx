import { Platform, TextInput, type TextInputProps } from 'react-native';

import { useTheme } from '../../design-system';
import { sanitizeUsernameInput } from './supernode';

type Props = Omit<TextInputProps, 'value' | 'onChangeText'> & {
  value: string;
  onChangeValue: (v: string) => void;
};

/**
 * Campo de @username: converte para minúsculas e remove caracteres inválidos ENQUANTO digita.
 *
 * Android: um campo controlado que reescreve o texto (ex.: "P" -> "p") briga com o buffer de
 * composição do teclado (Gboard etc.): digitando rápido, o teclado reaplica a composição antiga e
 * duplica letras ("pppepedpedrpedro"). `keyboardType="visible-password"` desliga a composição e as
 * sugestões — que não fazem sentido para username — e resolve o problema.
 */
export function UsernameInput({ value, onChangeValue, style, ...rest }: Props) {
  const { color } = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={(t) => {
        const clean = sanitizeUsernameInput(t);
        if (clean !== value) onChangeValue(clean);
      }}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      spellCheck={false}
      importantForAutofill="no"
      keyboardType={Platform.OS === 'android' ? 'visible-password' : 'ascii-capable'}
      maxLength={20}
      placeholderTextColor={color.textMuted}
      selectionColor={color.text}
      style={[{ flex: 1, color: color.text }, style]}
      {...rest}
    />
  );
}
