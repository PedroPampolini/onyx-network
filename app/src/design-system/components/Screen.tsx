import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { ScrollView, View, type ScrollViewProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../ThemeProvider';
import { space } from '../tokens';

/** Altura ocupada pela barra de abas flutuante (sem contar a safe area inferior). */
export const TAB_BAR_CLEARANCE = 96;

type Props = {
  children: ReactNode;
  header?: ReactNode;
  /** Fica fixo embaixo (ex.: campo de mensagem). Recebe o recuo da barra do sistema. */
  footer?: ReactNode;
  scroll?: boolean;
  /** Reserva espaço para a barra de abas flutuante. */
  withTabBar?: boolean;
  contentContainerStyle?: ScrollViewProps['contentContainerStyle'];
  /** "Puxar para atualizar" (só com scroll). */
  refreshControl?: ScrollViewProps['refreshControl'];
  /** Rolagem (só com scroll): para adiantar o que vem logo abaixo. */
  onScroll?: ScrollViewProps['onScroll'];
};

/**
 * Estrutura base de tela. O app roda edge-to-edge (Android 15+): o conteúdo
 * desenha sob as barras do sistema, então TODA tela deve usar <Screen> para
 * respeitar as safe areas de cima e de baixo.
 */
export function Screen({ children, header, footer, scroll = true, withTabBar, contentContainerStyle, refreshControl, onScroll }: Props) {
  const { color, mode } = useTheme();
  const insets = useSafeAreaInsets();

  // Quem encosta na borda inferior recebe o recuo: o rodapé, se existir; senão o conteúdo.
  const bottomPad = footer ? space[4] : (withTabBar ? TAB_BAR_CLEARANCE : space[4]) + insets.bottom;

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: color.background,
        paddingTop: insets.top,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      {header}
      {scroll ? (
        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
          onScroll={onScroll}
          scrollEventThrottle={onScroll ? 250 : undefined}
          contentContainerStyle={[{ paddingHorizontal: 14, paddingBottom: bottomPad, gap: space[3] }, contentContainerStyle]}>
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1, paddingBottom: bottomPad }, contentContainerStyle as object]}>{children}</View>
      )}
      {footer ? <View style={{ paddingBottom: insets.bottom, backgroundColor: color.background }}>{footer}</View> : null}
    </View>
  );
}
