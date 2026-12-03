import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useTheme } from '../ThemeProvider';

/** Ícones de traço fino (estilo Obsidian). Adicione novos ao mapa `paths`. */
export type IconName =
  | 'home'
  | 'search'
  | 'plus'
  | 'chat'
  | 'user'
  | 'heart'
  | 'repost'
  | 'shield'
  | 'lock'
  | 'back'
  | 'send'
  | 'check'
  | 'checks'
  | 'mailbox'
  | 'node'
  | 'copy'
  | 'sun'
  | 'moon'
  | 'trash';

type Props = { name: IconName; size?: number; color?: string; strokeWidth?: number; /** Preenchido (ex.: coração curtido). */ filled?: boolean };

export function Icon({ name, size = 20, color, strokeWidth = 1.6, filled }: Props) {
  const theme = useTheme();
  const stroke = color ?? theme.color.text;
  const common = { stroke, strokeWidth, fill: filled ? stroke : 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no">
      {render(name, common)}
    </Svg>
  );
}

function render(name: IconName, p: Record<string, unknown>) {
  switch (name) {
    case 'home':
      return <Path {...p} d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />;
    case 'search':
      return (
        <>
          <Circle {...p} cx={11} cy={11} r={7} />
          <Path {...p} d="M20 20l-3.5-3.5" />
        </>
      );
    case 'plus':
      return <Path {...p} d="M12 5v14M5 12h14" />;
    case 'chat':
      return <Path {...p} d="M4 5h16v11H9l-5 4z" />;
    case 'user':
      return (
        <>
          <Circle {...p} cx={12} cy={8} r={4} />
          <Path {...p} d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
        </>
      );
    case 'heart':
      return <Path {...p} d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />;
    case 'repost':
      return <Path {...p} d="M17 3l3 3-3 3M4 12V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 12v3a3 3 0 0 1-3 3H4" />;
    case 'shield':
      return <Path {...p} d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4" />;
    case 'lock':
      return (
        <>
          <Rect {...p} x={5} y={11} width={14} height={9} rx={2} />
          <Path {...p} d="M8 11V8a4 4 0 0 1 8 0v3" />
        </>
      );
    case 'back':
      return <Path {...p} d="M15 5l-7 7 7 7" />;
    case 'send':
      return <Path {...p} d="M5 12h14M13 6l6 6-6 6" />;
    case 'check':
      return <Path {...p} d="M5 13l4 4 10-10" />;
    case 'checks':
      return <Path {...p} d="M2 13l4 4 8-9M10 15l2 2 8-9" />;
    case 'mailbox':
      return (
        <>
          <Rect {...p} x={3} y={6} width={18} height={13} rx={2} />
          <Path {...p} d="M3 9l9 5 9-5" />
        </>
      );
    case 'node':
      return (
        <>
          <Circle {...p} cx={12} cy={12} r={3} />
          <Circle {...p} cx={12} cy={12} r={8} />
        </>
      );
    case 'copy':
      return (
        <>
          <Rect {...p} x={8} y={8} width={12} height={12} rx={2} />
          <Path {...p} d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
        </>
      );
    case 'sun':
      return (
        <>
          <Circle {...p} cx={12} cy={12} r={4} />
          <Path {...p} d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </>
      );
    case 'moon':
      return <Path {...p} d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />;
    case 'trash':
      return <Path {...p} d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />;
  }
}
