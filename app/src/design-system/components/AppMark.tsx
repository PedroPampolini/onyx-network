import Svg, { Path } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

/**
 * Marca do app: a pedra de ônix lapidada do ícone (docs/brand/onyx-mark.svg). Aparece no lugar da foto de quem
 * não tem foto. O miolo cheio é "a sua chave"; os seis traços são as facetas.
 */
export function AppMark({ size = 24, color }: { size?: number; color?: string }) {
  const theme = useTheme();
  const c = color ?? theme.color.textMuted;
  const p = { stroke: c, strokeWidth: 1.4, fill: 'none', strokeLinejoin: 'round', strokeLinecap: 'round' } as const;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no">
      {/* contorno hexagonal, miolo cheio e facetas */}
      <Path {...p} d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z" />
      <Path fill={c} d="M12 8.5l3.03 1.75v3.5L12 15.5l-3.03-1.75v-3.5z" />
      <Path {...p} d="M12 2.5v6M20.2 7.25l-5.17 3M20.2 16.75l-5.17-3M12 21.5v-6M3.8 16.75l5.17-3M3.8 7.25l5.17 3" />
    </Svg>
  );
}
