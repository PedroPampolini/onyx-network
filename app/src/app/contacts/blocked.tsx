import { router } from 'expo-router';
import { View } from 'react-native';

import { fingerprint } from '../../../modules/onyx-tor';
import { Avatar, Button, Card, Divider, IconButton, Screen, Text, space } from '../../design-system';
import { contactsStore, useContacts } from '../../features/contacts/useContacts';

/**
 * Contatos bloqueados. Bloquear não avisa a pessoa (ela vê "entregue"); as mensagens dela são
 * descartadas sem salvar. Desbloquear volta para contato aceito — o que chegou durante o bloqueio
 * não é recuperável. Sem "Remover" aqui de propósito: remover apagaria o bloqueio e a pessoa
 * voltaria a mandar pedidos de mensagem (decisão do proprietário, 2026-11-24).
 */
export default function BlockedContactsScreen() {
  const blocked = useContacts().filter((c) => c.status === 'blocked');

  return (
    <Screen
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
          <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
          <Text variant="heading" accessibilityRole="header">
            Contatos bloqueados
          </Text>
        </View>
      }>
      {blocked.length === 0 ? (
        <Card>
          <Text tone="secondary">Ninguém bloqueado.</Text>
        </Card>
      ) : (
        <Card style={{ gap: 0, paddingVertical: space[1] }}>
          {blocked.map((c, i) => (
            <View key={c.root} style={{ gap: space[2], paddingVertical: space[3] }}>
              {i > 0 ? <Divider style={{ marginBottom: space[3] }} /> : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
                <Avatar name={c.name} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {c.name}
                  </Text>
                  <Text variant="caption" tone="muted" numberOfLines={1}>
                    {c.username ? `@${c.username} · ` : ''}
                    {fingerprint(c.root)}
                  </Text>
                </View>
              </View>
              <Button
                label="Desbloquear"
                onPress={async () => {
                  await contactsStore.setStatus(c.root, 'accepted');
                  router.push({ pathname: '/chat/[root]', params: { root: c.root } });
                }}
              />
            </View>
          ))}
        </Card>
      )}
      <Text variant="caption" tone="muted">
        Quem você bloqueia não é avisado: as mensagens aparecem como entregues para a pessoa, mas são descartadas aqui sem
        serem salvas. Mensagens recebidas durante o bloqueio não podem ser recuperadas.
      </Text>
    </Screen>
  );
}
