import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';

import { OnyxTor, fingerprint } from '../../../modules/onyx-tor';
import { Avatar, Button, Card, IconButton, Input, MessageBubble, Screen, SystemNotice, Text, space, useTheme } from '../../design-system';
import { confirmRemoveContact } from '../../features/contacts/removeContact';
import { contactsStore, useContacts } from '../../features/contacts/useContacts';
import { nodeStore } from '../../features/node/nodeStore';
import { useOnyxNode } from '../../features/node/useOnyxNode';
import { useAuthor, usePhoto } from '../../features/profile/profileStore';

const PEER_COPY: Record<string, string> = {
  connecting: 'conectando via Tor…',
  retrying: 'conexão falhou, tentando de novo…',
  open: 'conectado · identidade verificada',
  closed: 'desconectado',
  failed: 'inalcançável agora',
};

export default function ChatScreen() {
  const { color } = useTheme();
  const { root: rawRoot } = useLocalSearchParams<{ root: string }>();
  const root = rawRoot ?? '';
  useContacts(); // re-renderiza se o contato mudar (ex.: novo .onion)
  const contact = contactsStore.byRoot(root);
  const node = useOnyxNode();
  const [draft, setDraft] = useState('');
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const messages = node.chats[root] ?? [];
  const peer = node.peers[root];
  const ready = node.state.status === 'ready';

  useEffect(() => {
    nodeStore.setOpenChat(root);
    return () => nodeStore.setOpenChat(null);
  }, [root]);

  // Aquecimento: abre a sessão autenticada ao entrar na conversa.
  useEffect(() => {
    if (ready && contact && contact.status !== "blocked") nodeStore.warmUp(contact.root, contact.onion);
  }, [ready, contact]);

  if (!contact) {
    return (
      <Screen>
        <Text tone="secondary">Contato não encontrado.</Text>
      </Screen>
    );
  }

  const blocked = contact.status === 'blocked';

  const send = () => {
    if (!draft.trim() || blocked) return;
    // Responder a um pedido = aceitar a conversa.
    if (contact.status === 'request') contactsStore.setStatus(contact.root, 'accepted').catch(() => {});
    nodeStore.send(contact.root, contact.onion, draft);
    setDraft('');
  };

  const status = !ready ? `nó ${node.state.status}` : peer ? PEER_COPY[peer.state] : 'toque para conectar';
  const e2ee = node.e2ee[root];
  const e2eeText =
    e2ee?.state === 'ready'
      ? 'Criptografia ponta a ponta · toque para ver o número de segurança'
      : e2ee?.state === 'negotiating'
        ? 'Negociando criptografia ponta a ponta…'
        : e2ee?.state === 'error'
          ? `Falha na criptografia: ${e2ee.detail ?? 'erro desconhecido'}`
          : 'Mensagens cifradas ponta a ponta (Signal)';

  const showSafetyNumber = async () => {
    const n = await OnyxTor?.safetyNumber(contact.root).catch(() => null);
    if (!n) {
      Alert.alert('Número de segurança', 'Disponível depois da primeira mensagem trocada com esta pessoa.');
      return;
    }
    const groups = n.match(/.{1,5}/g)!;
    const lines = [0, 4, 8].map((i) => groups.slice(i, i + 4).join('  ')).join('\n');
    Alert.alert(
      'Número de segurança',
      `${lines}\n\nCompare com o número no aparelho de ${contact.name}. Se for igual, ninguém está interceptando a conversa.`,
    );
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen
        scroll={false}
        header={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4], borderBottomWidth: 1, borderBottomColor: color.border }}>
            <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Perfil de ${contact.name}`}
              onPress={() => router.push({ pathname: '/u/[author]', params: { author: contact.root, from: 'chat' } })}
              style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space[3], opacity: pressed ? 0.7 : 1 })}>
              <ChatAvatar root={contact.root} name={contact.name} online={peer?.state === 'open'} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {contact.name}
                </Text>
                <Text variant="caption" tone="muted" numberOfLines={1}>
                  {contact.username ? `${contact.username} · ${status}` : status}
                </Text>
              </View>
            </Pressable>
            <IconButton
              icon="trash"
              variant="plain"
              accessibilityLabel={`Remover ${contact.name}`}
              onPress={() => confirmRemoveContact(contact, () => router.back())}
            />
          </View>
        }
        footer={
          <View style={{ flexDirection: 'row', gap: space[2], padding: 14, borderTopWidth: 1, borderTopColor: color.border }}>
            <Input
              accessibilityLabel="Mensagem"
              placeholder={blocked ? 'Contato bloqueado' : ready ? 'Mensagem' : 'Aguardando o nó…'}
              value={draft}
              onChangeText={setDraft}
              editable={ready && !blocked}
              onSubmitEditing={send}
              returnKeyType="send"
            />
            <IconButton icon="send" variant="solid" size={48} accessibilityLabel="Enviar" onPress={send} disabled={!ready || blocked || !draft.trim()} />
          </View>
        }>
        <ScrollView
          ref={scroll}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          contentContainerStyle={{ padding: space[4], gap: space[3] }}>
          <SystemNotice icon="shield" text={`Identidade ${fingerprint(contact.root)}`} />
          <Pressable accessibilityRole="button" accessibilityLabel="Ver número de segurança" onPress={showSafetyNumber}>
            <SystemNotice icon="lock" text={e2eeText} />
          </Pressable>
          {node.keyChanged[root] ? (
            <Card>
              <Text variant="bodyStrong">A chave de criptografia de {contact.name} mudou</Text>
              <Text variant="caption" tone="secondary">
                Isso acontece quando a pessoa reinstala o app ou troca de aparelho. Também poderia indicar alguém tentando
                interceptar a conversa: confira o número de segurança com ela pessoalmente.
              </Text>
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button label="Ver número" style={{ flex: 1 }} onPress={showSafetyNumber} />
                <Button label="Entendi" variant="secondary" style={{ flex: 1 }} onPress={() => nodeStore.dismissKeyChanged(root)} />
              </View>
            </Card>
          ) : null}
          {blocked ? (
            <Card>
              <Text variant="bodyStrong">Você bloqueou {contact.name}</Text>
              <Text variant="caption" tone="secondary">
                As mensagens dessa pessoa são descartadas sem aviso a ela. Desbloqueie para voltar a conversar.
              </Text>
              <Button label="Desbloquear" onPress={() => contactsStore.setStatus(contact.root, 'accepted')} />
            </Card>
          ) : null}
          {contact.status === 'request' ? (
            <Card>
              <Text variant="bodyStrong">{contact.name} quer conversar com você</Text>
              <Text variant="caption" tone="secondary">
                A identidade foi verificada, mas essa pessoa não está nos seus contatos. Confira a impressão digital acima
                com ela antes de aceitar.
              </Text>
              <View style={{ flexDirection: 'row', gap: space[2] }}>
                <Button label="Aceitar" style={{ flex: 1 }} onPress={() => contactsStore.setStatus(contact.root, 'accepted')} />
                <Button
                  label="Bloquear"
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={() =>
                    Alert.alert(
                      `Bloquear ${contact.name}?`,
                      'As mensagens dessa pessoa serão descartadas sem aviso a ela. Você pode desbloquear em Perfil → Contatos bloqueados.',
                      [
                        { text: 'Cancelar', style: 'cancel' },
                        {
                          text: 'Bloquear',
                          style: 'destructive',
                          onPress: async () => {
                            await contactsStore.setStatus(contact.root, 'blocked');
                            router.back();
                          },
                        },
                      ],
                    )
                  }
                />
              </View>
            </Card>
          ) : null}
          {messages.map((m) => (
            <Pressable
              key={m.id}
              disabled={m.state !== 'failed'}
              accessibilityHint={m.state === 'failed' ? 'Toque para reenviar' : undefined}
              onPress={() => nodeStore.retry(contact.root, contact.onion, m.id)}>
              <MessageBubble
                direction={m.direction}
                text={m.text}
                time={new Date(m.at).toLocaleTimeString().slice(0, 5)}
                state={m.state}
                meta={
                  m.state === 'failed'
                    ? 'toque para reenviar'
                    : m.state === 'stored'
                      ? (m.error ?? 'guardada na rede')
                      : m.state === 'queued'
                        ? undefined
                      : m.rttMs != null
                      ? `${(m.rttMs / 1000).toFixed(1)} s`
                      : undefined
                }
              />
            </Pressable>
          ))}
        </ScrollView>
      </Screen>
    </KeyboardAvoidingView>
  );
}

/** Foto do perfil público do contato (se houver). */
function ChatAvatar({ root, name, online }: { root: string; name: string; online: boolean }) {
  const a = useAuthor(root, name);
  const photo = usePhoto(a.photo || null);
  return <Avatar name={name} online={online} uri={photo} />;
}
