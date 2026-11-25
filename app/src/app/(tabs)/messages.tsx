import { router } from 'expo-router';
import { Pressable, View } from 'react-native';

import {
  Avatar,
  Button,
  Card,
  Divider,
  IconButton,
  Pill,
  Screen,
  ScreenHeader,
  Text,
  radius,
  space,
  useTheme,
} from '../../design-system';
import { confirmRemoveContact } from '../../features/contacts/removeContact';
import { useContacts, type Contact } from '../../features/contacts/useContacts';
import { useIdentity } from '../../features/identity/identityStore';
import { supernode } from '../../features/supernode/supernode';
import { useOnyxNode } from '../../features/node/useOnyxNode';

const PEER_LABEL: Record<string, string> = {
  connecting: 'conectando…',
  retrying: 'tentando de novo…',
  open: 'conectado',
  closed: 'desconectado',
  failed: 'inalcançável',
};

export default function ConversationsScreen() {
  const contacts = useContacts();
  const node = useOnyxNode();
  const identity = useIdentity();
  const accepted = contacts.filter((c) => c.status === 'accepted');
  const requests = contacts.filter((c) => c.status === 'request');

  return (
    <Screen
      withTabBar
      header={
        <ScreenHeader
          title="Conversas"
          right={
            <>
              <IconButton icon="user" accessibilityLabel="Meu cartão" onPress={() => router.push('/card')} />
              <IconButton icon="plus" variant="solid" accessibilityLabel="Adicionar contato" onPress={() => router.push('/contacts/add')} />
            </>
          }
        />
      }>
      {supernode && !identity.username ? (
        <Card>
          <Text variant="bodyStrong">Escolha seu @username</Text>
          <Text variant="caption" tone="secondary">
            Assim as pessoas te encontram pela busca. O QR code continua funcionando sem ele.
          </Text>
          <Button label="Escolher @username" onPress={() => router.push('/username')} />
        </Card>
      ) : null}

      {requests.length > 0 ? (
        <>
          <Text variant="label" tone="secondary" style={{ paddingHorizontal: space[2] }}>
            Pedidos de mensagem
          </Text>
          <ContactList contacts={requests} />
        </>
      ) : null}

      {accepted.length > 0 ? (
        <>
          {requests.length > 0 ? (
            <Text variant="label" tone="secondary" style={{ paddingHorizontal: space[2] }}>
              Contatos
            </Text>
          ) : null}
          <ContactList contacts={accepted} />
        </>
      ) : requests.length === 0 ? (
        <Card>
          <Text variant="heading">Nenhum contato ainda</Text>
          <Text tone="secondary">
            Escaneie o QR code do "Meu cartão" da outra pessoa. Se ela te adicionar primeiro e mandar mensagem, você recebe
            um pedido aqui.
          </Text>
          <Button label="Adicionar contato" icon="plus" onPress={() => router.push('/contacts/add')} />
          <Button label="Mostrar meu cartão" variant="secondary" onPress={() => router.push('/card')} />
        </Card>
      ) : null}

      <View style={{ alignItems: 'flex-start' }}>
        <Pill label={node.state.status === 'ready' ? 'Nó ativo' : `Nó: ${node.state.status}`} dot dotActive={node.state.status === 'ready'} />
      </View>
    </Screen>
  );
}

function ContactList({ contacts }: { contacts: Contact[] }) {
  const { color } = useTheme();
  const node = useOnyxNode();
  return (
    <Card style={{ gap: 0, paddingVertical: space[1] }}>
      {contacts.map((c, i) => {
        const msgs = node.chats[c.root] ?? [];
        const last = msgs[msgs.length - 1];
        const peer = node.peers[c.root];
        const unread = node.unread[c.root] ?? 0;
        return (
          <View key={c.root}>
            {i > 0 ? <Divider /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Conversa com ${c.name}`}
              onPress={() => router.push({ pathname: '/chat/[root]', params: { root: c.root } })}
              onLongPress={() => confirmRemoveContact(c)}
              accessibilityHint="Toque longo para remover"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingVertical: space[3], opacity: pressed ? 0.7 : 1 })}>
              <Avatar name={c.name} online={peer?.state === 'open'} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {c.name}
                  {c.username ? <Text variant="caption" tone="muted">{`  @${c.username}`}</Text> : null}
                </Text>
                <Text variant="caption" tone="muted" numberOfLines={1}>
                  {last ? `${last.direction === 'out' ? 'Você: ' : ''}${last.text}` : peer ? PEER_LABEL[peer.state] : 'sem mensagens'}
                </Text>
              </View>
              {unread > 0 ? (
                <View style={{ minWidth: 22, height: 22, borderRadius: radius.pill, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 }}>
                  <Text variant="micro" style={{ color: color.onPrimary }}>
                    {unread}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </View>
        );
      })}
    </Card>
  );
}
