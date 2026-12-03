import { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { space } from '../tokens';
import { Text } from './Text';

/**
 * Carregamento de rede (Tor), com etapas. Anéis concêntricos (as camadas de uma cebola): cada etapa concluída
 * "acende" um anel e a etapa atual pulsa. Sem etapas conhecidas (`steps` vazio), só pulsa.
 *
 *   <NetLoader steps={['Procurando os supernós', 'Lendo o perfil', 'Baixando os posts']} step={1} />
 */
export function NetLoader({ steps = [], step = 0, label, detail }: { steps?: string[]; step?: number; label?: string; detail?: string }) {
  const { color } = useTheme();
  const pulse = useRef(new Animated.Value(0)).current;
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    const b = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 2400, easing: Easing.linear, useNativeDriver: true }));
    a.start();
    b.start();
    return () => {
      a.stop();
      b.stop();
    };
  }, [pulse, spin]);

  const rings = Math.max(3, steps.length);
  const SIZE = 72;
  const current = Math.min(step, rings - 1);
  const text = label ?? steps[current] ?? 'Buscando na rede…';
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={text} style={{ alignItems: 'center', gap: space[3], paddingVertical: space[5] }}>
      <View style={{ width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' }}>
        {Array.from({ length: rings }, (_, i) => {
          const d = SIZE * ((i + 1) / rings);
          const done = steps.length > 0 && i < current;
          const active = steps.length === 0 || i === current;
          const scale = active ? pulse.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.06] }) : 1;
          const opacity = active ? pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) : done ? 0.9 : 0.18;
          return (
            <Animated.View
              key={i}
              style={{
                position: 'absolute',
                width: d,
                height: d,
                borderRadius: d / 2,
                borderWidth: done || active ? 1.5 : 1,
                borderColor: color.text,
                opacity,
                transform: [{ scale }],
              }}
            />
          );
        })}
        {/* ponto orbitando: "ainda trabalhando" mesmo quando uma etapa demora */}
        <Animated.View
          style={{
            position: 'absolute',
            width: SIZE,
            height: SIZE,
            transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }],
          }}>
          <View style={{ position: 'absolute', top: -3, left: SIZE / 2 - 3, width: 6, height: 6, borderRadius: 3, backgroundColor: color.text }} />
        </Animated.View>
      </View>
      <Text variant="caption" tone="secondary" style={{ textAlign: 'center' }}>
        {text}
      </Text>
      {steps.length > 1 ? (
        <Text variant="micro" tone="muted">
          etapa {current + 1} de {steps.length}
          {detail ? ` · ${detail}` : ''}
        </Text>
      ) : detail ? (
        <Text variant="micro" tone="muted">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

/** Carregamento discreto, numa linha (ex.: "buscando respostas"). */
export function InlineLoader({ label }: { label?: string }) {
  const { color } = useTheme();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: true }));
    a.start();
    return () => a.stop();
  }, [v]);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label ?? 'Carregando'} style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], paddingVertical: space[1] }}>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {[0, 1, 2].map((i) => (
          <Animated.View
            key={i}
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: color.textSecondary,
              opacity: v.interpolate({
                inputRange: [0, (i + 0.5) / 4, (i + 1.5) / 4, 1],
                outputRange: [0.2, 1, 0.2, 0.2],
                extrapolate: 'clamp',
              }),
            }}
          />
        ))}
      </View>
      {label ? (
        <Text variant="caption" tone="muted">
          {label}
        </Text>
      ) : null}
    </View>
  );
}
