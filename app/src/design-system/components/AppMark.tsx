import Svg, { Path } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

/**
 * Marca do app (PROVISÓRIA): uma pedra de ônix lapidada. É o que aparece no lugar da foto de quem não tem foto.
 * Quando o ícone oficial existir, troque só o desenho aqui — o Avatar e o resto do app usam este componente.
 */
export function AppMark({ size = 24, color }: { size?: number; color?: string }) {
  const theme = useTheme();
  const c = color ?? theme.color.textMuted;
  const p = { stroke: c, strokeWidth: 1.4, fill: 'none', strokeLinejoin: 'round', strokeLinecap: 'round' } as const;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no">
      {/* contorno hexagonal + facetas */}
      <Path {...p} d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z" />
      <Path {...p} d="M12 7.2l4.1 2.4v4.8L12 16.8l-4.1-2.4V9.6z" />
      <Path {...p} d="M12 2.5v4.7M20.2 7.25l-4.1 2.35M20.2 16.75l-4.1-2.35M12 21.5v-4.7M3.8 16.75l4.1-2.35M3.8 7.25l4.1 2.35" />
    </Svg>
  );
}
