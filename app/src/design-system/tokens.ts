/**
 * Obsidian — tokens primitivos.
 * Componentes NÃO usam estes valores direto: usam o tema semântico (themes.ts).
 */

export const neutral = {
  0: '#000000',
  50: '#0A0A0A',
  100: '#0F0F0F',
  150: '#141414',
  200: '#1A1A1A',
  250: '#1F1F1F',
  300: '#262626',
  350: '#2A2A2A',
  400: '#333333',
  500: '#5E5E5E',
  600: '#777777',
  650: '#8A8A8A',
  700: '#9A9A9A',
  750: '#BDBDBD',
  800: '#D9D9D9',
  850: '#E4E4E4',
  900: '#F2F2F2',
  950: '#FAFAFA',
  1000: '#FFFFFF',
} as const;

/** Escala de espaçamento (base 4). */
export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
} as const;

export const radius = {
  sm: 8,
  md: 16,
  lg: 20,
  xl: 24,
  pill: 999,
} as const;

/** Nomes registrados em useFonts (src/app/_layout.tsx). */
export const fontFamily = {
  display: 'SpaceGrotesk_600SemiBold',
  displayBold: 'SpaceGrotesk_700Bold',
  displayMedium: 'SpaceGrotesk_500Medium',
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodySemiBold: 'Inter_600SemiBold',
} as const;

export const typeScale = {
  wordmark: { fontFamily: fontFamily.displayBold, fontSize: 22, letterSpacing: 7 },
  title: { fontFamily: fontFamily.displayBold, fontSize: 28, lineHeight: 34 },
  heading: { fontFamily: fontFamily.display, fontSize: 18, lineHeight: 24 },
  body: { fontFamily: fontFamily.body, fontSize: 15, lineHeight: 22 },
  bodyStrong: { fontFamily: fontFamily.bodySemiBold, fontSize: 15, lineHeight: 22 },
  label: { fontFamily: fontFamily.bodyMedium, fontSize: 13, lineHeight: 18 },
  caption: { fontFamily: fontFamily.body, fontSize: 12, lineHeight: 16 },
  micro: { fontFamily: fontFamily.bodyMedium, fontSize: 11, lineHeight: 14, letterSpacing: 0.4 },
  mono: { fontFamily: 'monospace', fontSize: 12, lineHeight: 18 },
} as const;

export type TypeVariant = keyof typeof typeScale;

export const hitSlop = 44;
