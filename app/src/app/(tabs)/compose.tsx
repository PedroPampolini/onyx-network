import { Card, Screen, ScreenHeader, Text } from '../../design-system';

export default function ComposeScreen() {
  return (
    <Screen withTabBar header={<ScreenHeader title="Publicar" />}>
      <Card>
        <Text variant="heading">Em breve — Fase 5</Text>
        <Text tone="secondary">
          Publicações assinadas, servidas pelo seu próprio nó e replicadas por seguidores e pelo supernó.
        </Text>
      </Card>
    </Screen>
  );
}
