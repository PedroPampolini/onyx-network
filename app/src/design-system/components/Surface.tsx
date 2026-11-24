import { StyleSheet, View, type ViewProps } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { radius, space } from '../tokens';
import { Text } from './Text';

/** Cartão base Obsidian: superfície escura, borda fina, cantos grandes. */
export function Card({ style, ...rest }: ViewProps) {
  const { color } = useTheme();
  return (
    <View
      {...rest}
      style={[
        {
          backgroundColor: color.surface,
          borderColor: color.border,
          borderWidth: 1,
          borderRadius: radius.xl,
          padding: space[4],
          gap: space[3],
        },
        style,
      ]}
    />
  );
}

export function Divider({ style }: { style?: ViewProps['style'] }) {
  const { color } = useTheme();
  return <View style={[{ height: StyleSheet.hairlineWidth, backgroundColor: color.border }, style]} />;
}

const GRID = 24;

/** Área com grade sutil — placeholder de mídia. */
export function GridPlaceholder({ height = 180, label = '[ IMAGEM ]' }: { height?: number; label?: string }) {
  const { color } = useTheme();
  const cols = Array.from({ length: 18 });
  const rows = Array.from({ length: Math.ceil(height / GRID) });
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Imagem"
      style={{
        height,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: color.border,
        backgroundColor: color.surfaceSunken,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      {cols.map((_, i) => (
        <View key={`c${i}`} style={[styles.vLine, { left: i * GRID, backgroundColor: color.gridLine }]} />
      ))}
      {rows.map((_, i) => (
        <View key={`r${i}`} style={[styles.hLine, { top: i * GRID, backgroundColor: color.gridLine }]} />
      ))}
      <View style={{ backgroundColor: color.surfaceSunken, paddingHorizontal: space[2] }}>
        <Text variant="micro" tone="muted" style={{ letterSpacing: 2.4 }}>
          {label}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  vLine: { position: 'absolute', top: 0, bottom: 0, width: 1 },
  hLine: { position: 'absolute', left: 0, right: 0, height: 1 },
});
