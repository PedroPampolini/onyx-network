import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';

import { Avatar, Button, Card, IconButton, Input, Screen, Text, space, useTheme } from '../design-system';
import { identityStore, useIdentity } from '../features/identity/identityStore';
import { useOnyxNode } from '../features/node/useOnyxNode';
import { pickProfilePhoto, type PickedPhoto } from '../features/profile/photo';
import { cancelMineTag, mineTag, nameProblem, normalizeName, publishProfile, tagForName, useMyProfile, usePhoto } from '../features/profile/profileStore';

const EXPECTED_TRIES = 64;

/**
 * Perfil público (Fase 5a): nome de usuário#tag, nome de exibição, bio e foto.
 * A tag nasce de uma prova de trabalho presa à chave E ao nome de usuário (tag v2): trocar o nome de usuário gera
 * uma tag nova. O nome de exibição é livre (não é único) e muda a qualquer hora, sem prova.
 */
export default function ProfileEditScreen() {
  const { color } = useTheme();
  const identity = useIdentity();
  const node = useOnyxNode();
  const { profile } = useMyProfile();
  const [name, setName] = useState(profile?.name ?? normalizeName(identity.name ?? '').replace(/[^a-z0-9_.]/g, '').slice(0, 20));
  const [display, setDisplay] = useState(profile?.display ?? identity.name ?? '');
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [photo, setPhoto] = useState(profile?.photo ?? '');
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const [mining, setMining] = useState<{ tries: number; since: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentPhoto = usePhoto(photo || null);
  const startedRef = useRef(0);

  const [mined, setMined] = useState(0);
  const n = normalizeName(name);
  const problem = n ? nameProblem(n) : 'escolha um nome de usuário';
  const ready = node.state.status === 'ready';
  // Tag deste nome de usuário (já gerada antes, neste aparelho ou ao restaurar a frase), ou null.
  const tag = useMemo(() => (problem ? null : tagForName(n)), [n, problem, mined]);
  const renaming = !!profile && n !== profile.name;

  const generate = async () => {
    setError(null);
    startedRef.current = Date.now();
    setMining({ tries: 0, since: startedRef.current });
    try {
      await mineTag(n, (tries) => setMining({ tries, since: startedRef.current }));
      setMined((x) => x + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMining(null);
    }
  };

  const publish = async () => {
    setBusy(true);
    setError(null);
    try {
      // O nome de exibição também vai para o cartão (o que os contatos veem no chat).
      if (display.trim() && display.trim() !== identity.name) await identityStore.setName(display.trim());
      await publishProfile({ name: n, display: display.trim(), bio, photo: picked ? '' : photo, photoData: picked?.data, photoMime: picked?.mime });
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
      <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
      <Text variant="heading" accessibilityRole="header">
        {profile ? 'Editar perfil' : 'Criar perfil público'}
      </Text>
    </View>
  );

  const elapsed = mining ? Math.round((Date.now() - mining.since) / 1000) : 0;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen header={header}>
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
            <Avatar name={display || n || 'Você'} size={72} uri={picked?.uri ?? currentPhoto} />
            <View style={{ flex: 1, gap: space[2] }}>
              <Button
                label={picked || photo ? 'Trocar foto' : 'Escolher foto'}
                variant="secondary"
                onPress={async () => {
                  try {
                    const p = await pickProfilePhoto();
                    if (p) setPicked(p);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              />
              {picked || photo ? (
                <Button
                  label="Remover foto"
                  variant="ghost"
                  onPress={() => {
                    setPicked(null);
                    setPhoto('');
                  }}
                />
              ) : null}
            </View>
          </View>
        </Card>

        <Card>
          <Input
            label="Nome de usuário (como te encontram na busca)"
            value={name}
            onChangeText={setName}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={24}
            editable={!mining}
          />
          <Text variant="caption" tone={problem && name ? 'danger' : 'muted'}>
            {problem && name ? problem : `Vai aparecer como ${n || 'nome'}#${tag ?? '······'}. A tag é deste nome de usuário: trocar o nome gera outra tag.`}
          </Text>
          <Input label="Nome de exibição (livre, pode repetir)" value={display} onChangeText={setDisplay} maxLength={40} />
          <Input label="Bio" value={bio} onChangeText={setBio} maxLength={300} multiline shape="box" style={{ minHeight: 88 }} />
          <Text variant="micro" tone="muted">
            {bio.length}/300
          </Text>
        </Card>

        <Card>
          <Text variant="label" tone="secondary">
            Tag
          </Text>
          {problem ? (
            <Text variant="caption" tone="muted">
              Escolha um nome de usuário válido para gerar a tag.
            </Text>
          ) : tag ? (
            <View style={{ gap: space[1] }}>
              <Text variant="title">
                {n}#{tag}
              </Text>
              {renaming ? (
                <Text variant="caption" tone="secondary">
                  Nome de usuário novo, tag nova. Ao publicar, {profile!.name}#{profile!.tag} sai da busca.
                </Text>
              ) : null}
            </View>
          ) : mining ? (
            <View style={{ gap: space[2] }}>
              <Text variant="bodyStrong">Gerando a tag de {n}…</Text>
              <Text variant="caption" tone="secondary">
                {mining.tries} tentativa(s) · {elapsed} s · em média são ~{EXPECTED_TRIES}, mas às vezes leva bem mais.
                Deixe o app aberto.
              </Text>
              <Button label="Cancelar" variant="ghost" onPress={() => cancelMineTag()} />
            </View>
          ) : (
            <View style={{ gap: space[2] }}>
              <Text variant="caption" tone="secondary">
                {renaming
                  ? `Trocar o nome de usuário gera uma tag nova (de novo, cerca de 1 minuto). ${profile!.name}#${profile!.tag} deixa de valer quando você publicar.`
                  : 'Os 6 números vêm de um cálculo que o celular faz uma vez (cerca de 1 minuto) e ficam presos à sua conta e a este nome de usuário. Isso impede que alguém copie o seu nome#tag ou crie contas em massa. Restaurar a frase e usar o mesmo nome gera a mesma tag.'}
              </Text>
              <Button label={`Gerar a tag de ${n}`} icon="shield" onPress={generate} />
            </View>
          )}
        </Card>

        <Text variant="caption" tone="secondary">
          Seu perfil é público: qualquer pessoa pode ver nome, foto e bio, e quem tiver uma cópia pode guardá-la. O seu
          endereço só vai para quem tocar em "Conversar", como acontece com o QR code.
        </Text>
        {error ? (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        ) : null}
        {!ready ? (
          <Text variant="caption" tone="muted">
            Aguardando o seu nó conectar à rede Tor…
          </Text>
        ) : null}
        <Button label={busy ? 'Publicando…' : 'Publicar perfil'} disabled={!tag || !!problem || busy || !ready || !!mining} onPress={publish} />
      </Screen>
    </KeyboardAvoidingView>
  );
}
