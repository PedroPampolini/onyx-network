import { router } from 'expo-router';
import { useEffect } from 'react';
import { Alert, Pressable, View } from 'react-native';

import { Avatar, Card, IconButton, Screen, Text, space } from '../design-system';
import { followsStore, useFollows, type Follow } from '../features/follows/follows';
import { fetchProfile, usePhoto } from '../features/profile/profileStore';

/** Quem eu sigo (Fase 5b). Lista só deste aparelho; abrir a tela atualiza os perfis aos poucos. */
export default function FollowingScreen() {
  const follows = useFollows();

  // Atualiza nome/foto de quem eu sigo (fetchProfile já guarda o retrato novo; cache de 5 min).
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const f of followsStore.getSnapshot()) {
        if (!alive) return;
        await fetchProfile(f.root).catch(() => {});
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Seguindo · {follows.length}
          </Text>
        </View>
      }>
      {follows.length === 0 ? (
        <Card>
          <Text variant="bodyStrong">Você ainda não segue ninguém</Text>
          <Text variant="caption" tone="secondary">
            Busque alguém pelo nome e toque em "Seguir" no perfil. Os posts de quem você segue vão aparecer no feed.
          </Text>
        </Card>
      ) : (
        <Card style={{ gap: 0, paddingVertical: space[1] }}>
          {follows.map((f) => (
            <FollowRow key={f.root} f={f} />
          ))}
        </Card>
      )}
      <Text variant="caption" tone="muted">
        Essa lista fica só neste aparelho (e no seu backup cifrado). Ninguém, nem os supernós, sabe quem você segue.
      </Text>
    </Screen>
  );
}

function FollowRow({ f }: { f: Follow }) {
  const photo = usePhoto(f.photo || null);
  const title = f.display || f.name;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Perfil de ${title}`}
      onPress={() => router.push({ pathname: '/u/[author]', params: { author: f.root } })}
      onLongPress={() =>
        Alert.alert(`Deixar de seguir ${title}?`, undefined, [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Deixar de seguir', style: 'destructive', onPress: () => followsStore.unfollow(f.root).catch(() => {}) },
        ])
      }
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}>
      <Avatar name={title} size={40} uri={photo} />
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone="muted">
          {f.name}#{f.tag}
        </Text>
      </View>
    </Pressable>
  );
}
