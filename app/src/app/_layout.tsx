import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import {
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
  useFonts,
} from '@expo-google-fonts/space-grotesk';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { useEffect } from 'react';

import { ThemeProvider, useTheme } from '../design-system';
import { identityStore, useIdentity } from '../features/identity/identityStore';
import { useRecovery } from '../features/identity/recovery';
import { nodeStore } from '../features/node/nodeStore';
import '../features/supernode/supernode'; // passa ao nativo as sementes da rede de supernós o quanto antes
import '../features/contacts/contactSync'; // backup de contatos e cartões novos pela rede (ADR 0019 e 0023)
// Carregados já na abertura (e não só pelas abas): ao restaurar a frase, a tela de recuperação vem antes das abas e
// estes módulos precisam ouvir o nó ficar pronto para recuperar o perfil e os posts.
import '../features/profile/profileStore';
import '../features/feed/feed';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync().catch(() => {});
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <ThemeProvider>
      <RootStack />
    </ThemeProvider>
  );
}

function RootStack() {
  const { color } = useTheme();
  const identity = useIdentity();
  const recovering = useRecovery().active;

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(color.background).catch(() => {});
  }, [color.background]);

  // Onboarding interrompido: a frase não foi confirmada, então descartamos a identidade incompleta.
  useEffect(() => {
    identityStore.discardUnconfirmed().catch(() => {});
  }, []);

  // Com identidade pronta, o nó sobe sozinho (enquanto o app estiver aberto — ver ADR 0007).
  useEffect(() => {
    if (identity.ready) nodeStore.start();
  }, [identity.ready]);

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.background }, animation: 'fade' }}>
      <Stack.Protected guard={identity.ready && recovering}>
        <Stack.Screen name="recovering" />
      </Stack.Protected>
      <Stack.Protected guard={identity.ready && !recovering}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="chat/[root]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="contacts/add" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="contacts/blocked" />
        <Stack.Screen name="mailbox" />
        <Stack.Screen name="card" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="profile-edit" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="u/[author]" />
        <Stack.Screen name="following" />
        <Stack.Screen name="post/[author]/[hash]" />
        <Stack.Screen name="moderation" />
        <Stack.Screen name="lab" />
        <Stack.Screen name="design-system" />
      </Stack.Protected>
      <Stack.Protected guard={!identity.ready}>
        <Stack.Screen name="onboarding/index" />
        <Stack.Screen name="onboarding/create" />
        <Stack.Screen name="onboarding/restore" />
      </Stack.Protected>
    </Stack>
  );
}
