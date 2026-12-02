import { Link, router } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';

import { fingerprint } from '../../../modules/onyx-tor';
import {
  Avatar,
  Button,
  Card,
  Input,
  Divider,
  Icon,
  Screen,
  ScreenHeader,
  Text,
  radius,
  space,
  useTheme,
  useThemeContext,
  type IconName,
  type ThemePreference,
} from '../../design-system';
import { contactsStore } from '../../features/contacts/useContacts';
import { identityStore, useIdentity } from '../../features/identity/identityStore';
import { nodeStore } from '../../features/node/nodeStore';
import { feedStore } from '../../features/feed/feed';
import { followsStore, useFollows } from '../../features/follows/follows';
import { useMyProfile, usePhoto } from '../../features/profile/profileStore';

const THEME_OPTIONS: { key: ThemePreference; label: string; icon: IconName }[] = [
  { key: 'dark', label: 'Escuro', icon: 'moon' },
  { key: 'light', label: 'Claro', icon: 'sun' },
  { key: 'system', label: 'Sistema', icon: 'node' },
];

export default function ProfileScreen() {
  const { color } = useTheme();
  const { preference, setPreference } = useThemeContext();
  const identity = useIdentity();
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const { profile, tag } = useMyProfile();
  const photo = usePhoto(profile?.photo);
  const follows = useFollows();

  const confirmWipe = () =>
    Alert.alert(
      'Apagar identidade deste aparelho?',
      'Sem a frase de 24 palavras você NÃO conseguirá recuperar esta identidade. Contatos deste aparelho também serão apagados.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Apagar',
          style: 'destructive',
          onPress: async () => {
            await contactsStore.clear(); // apaga contatos E histórico
            await followsStore.clear();
            await feedStore.clear();
            nodeStore.resetHistory();
            await identityStore.wipe();
          },
        },
      ],
    );

  return (
    <Screen withTabBar header={<ScreenHeader title="Perfil" />}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
          <Avatar name={identity.name || 'Você'} size={56} uri={photo} />
          <View style={{ flex: 1 }}>
            <Text variant="heading">{identity.name || 'Sem nome'}</Text>
            {profile ? (
              <Text variant="label" tone="secondary">
                {profile.name}#{tag ?? profile.tag}
              </Text>
            ) : null}
            <Text variant="mono" tone="muted">
              {identity.root ? fingerprint(identity.root) : '—'}
            </Text>
          </View>
        </View>
        {editing ? (
          <View style={{ gap: space[2] }}>
            <Input label="Nome de exibição" value={nameDraft} onChangeText={setNameDraft} maxLength={40} autoFocus />
            <Button
              label="Salvar nome"
              disabled={!nameDraft.trim()}
              onPress={async () => {
                await identityStore.setName(nameDraft);
                setEditing(false);
              }}
            />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', gap: space[2] }}>
            <Button label="Meu cartão" icon="user" style={{ flex: 1 }} onPress={() => router.push('/card')} />
            <Button
              label="Editar nome"
              variant="secondary"
              style={{ flex: 1 }}
              onPress={() => {
                setNameDraft(identity.name ?? '');
                setEditing(true);
              }}
            />
          </View>
        )}
        {profile?.bio ? <Text variant="caption">{profile.bio}</Text> : null}
        {profile ? (
          <Button label="Editar perfil público" icon="user" variant="secondary" onPress={() => router.push('/profile-edit')} />
        ) : (
          <View style={{ gap: space[2] }}>
            <Text variant="caption" tone="secondary">
              Crie um perfil público (nome#tag, foto e bio) para as pessoas te acharem pela busca.
            </Text>
            <Button label="Criar perfil público" icon="user" variant="secondary" onPress={() => router.push('/profile-edit')} />
          </View>
        )}
      </Card>

      <Card>
        <Text variant="label" tone="secondary">
          Aparência
        </Text>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: space[2] }}>
          {THEME_OPTIONS.map((o) => {
            const active = preference === o.key;
            return (
              <Pressable
                key={o.key}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                onPress={() => setPreference(o.key)}
                style={{
                  flex: 1,
                  minHeight: 48,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: active ? color.primary : color.borderStrong,
                  backgroundColor: active ? color.primary : 'transparent',
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}>
                <Icon name={o.icon} size={16} color={active ? color.onPrimary : color.text} />
                <Text variant="label" style={{ color: active ? color.onPrimary : color.text }}>
                  {o.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card style={{ gap: 0, paddingVertical: space[1] }}>
        <NavRow href="/following" icon="user" label={`Seguindo · ${follows.length}`} />
        <Divider />
        <NavRow href="/mailbox" icon="mailbox" label="Mailbox de amigos" />
        <Divider />
        <NavRow href="/contacts/blocked" icon="lock" label="Contatos bloqueados" />
        <Divider />
        <NavRow href="/moderation" icon="shield" label="Silenciados e filtros" />
        <Divider />
        <NavRow href="/lab" icon="node" label="Diagnóstico do nó" />
        <Divider />
        <NavRow href="/design-system" icon="copy" label="Catálogo do design system" />
      </Card>

      <Button label="Apagar identidade deste aparelho" variant="ghost" onPress={confirmWipe} />
    </Screen>
  );
}

function NavRow({ href, icon, label }: { href: '/lab' | '/design-system' | '/contacts/blocked' | '/mailbox' | '/following' | '/moderation'; icon: IconName; label: string }) {
  const { color } = useTheme();
  return (
    <Link href={href} asChild>
      <Pressable accessibilityRole="link" style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: 52 }}>
        <Icon name={icon} size={18} />
        <Text style={{ flex: 1 }}>{label}</Text>
        <Icon name="send" size={16} color={color.textMuted} />
      </Pressable>
    </Link>
  );
}
