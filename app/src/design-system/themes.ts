import { neutral } from './tokens';

/**
 * Tema semântico. Todo componente lê cores daqui, nunca de `neutral` direto,
 * para que claro/escuro funcionem sem condicionais espalhadas.
 */
export type Theme = {
  mode: 'dark' | 'light';
  color: {
    background: string;
    surface: string;
    surfaceRaised: string;
    surfaceSunken: string;
    border: string;
    borderStrong: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    /** Ação principal (botão branco no escuro, preto no claro). */
    primary: string;
    onPrimary: string;
    /** Bolha de mensagem enviada. */
    bubbleOut: string;
    onBubbleOut: string;
    bubbleIn: string;
    /** Indicador "vivo" (nó ativo, online). */
    live: string;
    liveGlow: string;
    danger: string;
    overlay: string;
    gridLine: string;
  };
};

export const darkTheme: Theme = {
  mode: 'dark',
  color: {
    background: neutral[0],
    surface: neutral[50],
    surfaceRaised: neutral[150],
    surfaceSunken: '#050505',
    border: neutral[250],
    borderStrong: neutral[300],
    text: neutral[900],
    textSecondary: neutral[750],
    textMuted: neutral[650],
    primary: neutral[1000],
    onPrimary: neutral[0],
    bubbleOut: neutral[1000],
    onBubbleOut: neutral[0],
    bubbleIn: neutral[100],
    live: neutral[1000],
    liveGlow: 'rgba(255,255,255,0.55)',
    danger: '#FF6B6B',
    overlay: 'rgba(18,18,18,0.88)',
    gridLine: neutral[200],
  },
};

export const lightTheme: Theme = {
  mode: 'light',
  color: {
    background: neutral[950],
    surface: neutral[1000],
    surfaceRaised: neutral[900],
    surfaceSunken: '#EFEFEF',
    border: neutral[850],
    borderStrong: neutral[800],
    text: neutral[50],
    textSecondary: neutral[400],
    textMuted: neutral[500],
    primary: neutral[50],
    onPrimary: neutral[1000],
    bubbleOut: neutral[50],
    onBubbleOut: neutral[900],
    bubbleIn: neutral[1000],
    live: neutral[50],
    liveGlow: 'rgba(0,0,0,0.25)',
    danger: '#C62828',
    overlay: 'rgba(255,255,255,0.9)',
    gridLine: neutral[850],
  },
};
