import { Card, Input, Screen, ScreenHeader, Text } from '../../design-system';

export default function SearchScreen() {
  return (
    <Screen withTabBar header={<ScreenHeader title="Buscar" />}>
      <Input accessibilityLabel="Buscar usuário" placeholder="@username" autoCapitalize="none" autoCorrect={false} />
      <Card>
        <Text variant="heading">Em breve — Fase 3</Text>
        <Text tone="secondary">
          A busca por @username depende do registro de nomes e da resolução de identidade. Ela funcionará pelo supernó
          quando ele estiver online e por cache entre nós quando não estiver.
        </Text>
      </Card>
    </Screen>
  );
}
