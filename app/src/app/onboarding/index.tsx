import { router } from 'expo-router';
import { View } from 'react-native';

import { Button, Card, Icon, Screen, Text, space, useTheme } from '../../design-system';

export default function WelcomeScreen() {
  const { color } = useTheme();
  return (
    <Screen scroll={false}>
      <View style={{ flex: 1, justifyContent: 'space-between', padding: space[6] }}>
        <View style={{ gap: space[4], marginTop: space[12] }}>
          <Text variant="wordmark" accessibilityRole="header">
            ONYX
          </Text>
          <Text variant="title">Sua identidade, no seu aparelho.</Text>
          <Text tone="secondary">
            Sem servidor central e sem conta em empresa. Seu celular vira um ponto da rede Tor e você conversa direto com
            as pessoas.
          </Text>
        </View>

        <Card style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <Icon name="lock" size={18} color={color.textSecondary} />
          <Text variant="caption" tone="secondary" style={{ flex: 1 }}>
            Ao criar a identidade você recebe uma frase de 24 palavras. Ela é a ÚNICA forma de recuperar sua conta se
            perder ou trocar de celular. Ninguém, nem nós, consegue recuperá-la por você. Guarde com cuidado: quem tiver
            a frase tem a sua conta.
          </Text>
        </Card>

        <View style={{ gap: space[3] }}>
          <Button label="Criar identidade" icon="user" onPress={() => router.push('/onboarding/create')} />
          <Button label="Já tenho uma frase de recuperação" variant="secondary" onPress={() => router.push('/onboarding/restore')} />
        </View>
      </View>
    </Screen>
  );
}
