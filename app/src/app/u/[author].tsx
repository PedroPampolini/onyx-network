import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { fingerprint } from '../../../modules/onyx-tor';
import { Avatar, Button, Card, IconButton, InlineLoader, NetLoader, Screen, Text, space } from '../../design-system';
import { contactsStore, useContacts } from '../../features/contacts/useContacts';
import { feedStore, usePosts } from '../../features/feed/feed';
import { PostCard } from '../../features/feed/PostCard';
import { followsStore, useIsFollowing } from '../../features/follows/follows';
import { moderation, useModeration } from '../../features/moderation/moderation';
import { useIdentity } from '../../features/identity/identityStore';
import { fg } from '../../features/net/activity';
import { cachedProfile, fetchCard, fetchProfile, fetchPhoto, usePhoto, type OtherProfile } from '../../features/profile/profileStore';

/**
 * Perfil público de alguém (Fase 5a). `dup=1`: a busca achou outra conta com o mesmo nome#tag — o app não
 * escolhe uma em silêncio; a impressão digital (ou o QR em pessoa) é o que diferencia.
 */
export default function PublicProfileScreen() {
  const { author, dup, from } = useLocalSearchParams<{ author: string; dup?: string; from?: string }>();
  // Veio da própria conversa (toque no nome lá em cima): voltar para ela, em vez de empilhar outra igual.
  const openChat = () => (from === 'chat' && router.canGoBack() ? router.back() : router.push({ pathname: '/chat/[root]', params: { root: author } }));
  const identity = useIdentity();
  const contacts = useContacts();
  // Mostra na hora o que já está em cache (o feed adianta perfis com a rede ociosa) e atualiza pela rede.
  const [p, setP] = useState<OtherProfile | null | undefined>(() => cachedProfile(author) ?? undefined);
  const [step, setStep] = useState(0);
  const [postsLoading, setPostsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const photo = usePhoto(p?.photo);
  const existing = contacts.find((c) => c.root === author);
  const isMe = author === identity.root;
  const following = useIsFollowing(author);
  useModeration();
  const muted = moderation.isMuted(author);
  const posts = usePosts(() => feedStore.byAuthor(author, 50), [author]);
  // Quem não é seguido (nem sou eu): busca os posts recentes direto da rede ao abrir o perfil.
  useEffect(() => {
    if (following || author === identity.root) return;
    setPostsLoading(true);
    fg(feedStore.loadAuthor(author))
      .catch(() => {})
      .finally(() => setPostsLoading(false));
  }, [author, following, identity.root]);

  const load = useCallback(
    (force = false) => {
      setError(null);
      setStep(0);
      fg(async () => {
        const x = await fetchProfile(author, force);
        if (x?.photo) {
          setStep(1);
          await fetchPhoto(x.photo).catch(() => null);
        }
        return x;
      })
        .then(setP)
        .catch((e) => {
          setP((old) => old ?? null);
          setError(e instanceof Error ? e.message : String(e));
        });
    },
    [author],
  );
  useEffect(() => load(), [load]);

  const talk = async () => {
    setBusy(true);
    setError(null);
    try {
      const card = await fetchCard(author);
      if (!card) throw new Error('essa pessoa ainda não publicou o endereço na rede; peça o QR code a ela');
      const c = await contactsStore.addFromCard(card, identity.root, p ? `${p.name}#${p.tag}` : null);
      router.replace({ pathname: '/chat/[root]', params: { root: c.root } });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
      <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
      <Text variant="heading" accessibilityRole="header" style={{ flex: 1 }} numberOfLines={1}>
        {p ? p.display || p.name : 'Perfil'}
      </Text>
    </View>
  );

  return (
    <Screen header={header}>
      {p === undefined ? (
        <NetLoader steps={['Procurando os supernós responsáveis e lendo o perfil', 'Baixando a foto']} step={step} />
      ) : p === null ? (
        <>
          <Card>
            <Text variant="bodyStrong">{existing ? existing.name : 'Perfil não encontrado'}</Text>
            <Text variant="caption" tone="secondary">
              {error ?? (existing ? 'Essa pessoa é seu contato, mas não tem perfil público na rede.' : 'Nenhum supernó responsável tem um perfil válido dessa pessoa.')}
            </Text>
            <Text variant="mono" tone="muted">
              {fingerprint(author)}
            </Text>
            <Button label="Tentar de novo" variant="secondary" onPress={() => load(true)} />
          </Card>
          {existing && existing.status !== 'blocked' ? (
            <Button label="Abrir conversa" icon="chat" onPress={openChat} />
          ) : null}
        </>
      ) : (
        <>
          <Card>
            <View style={{ alignItems: 'center', gap: space[2] }}>
              <Avatar name={p.display || p.name} size={96} uri={photo} />
              <Text variant="title">{p.display || p.name}</Text>
              <Text variant="label" tone="secondary">
                {p.name}#{p.tag}
              </Text>
            </View>
            {p.bio ? <Text>{p.bio}</Text> : null}
            <Text variant="mono" tone="muted">
              {fingerprint(author)}
            </Text>
          </Card>

          {dup === '1' ? (
            <Card>
              <Text variant="bodyStrong" tone="danger">
                Nome repetido
              </Text>
              <Text variant="caption" tone="secondary">
                Outra conta usa exatamente {p.name}#{p.tag}. Confira a impressão digital acima com a pessoa (ou leia o QR
                code dela) antes de conversar.
              </Text>
            </Card>
          ) : null}

          {!isMe ? (
            <Button
              label={following ? 'Seguindo' : 'Seguir'}
              icon={following ? 'check' : 'plus'}
              variant={following ? 'secondary' : 'primary'}
              onPress={async () => {
                try {
                  if (following) await followsStore.unfollow(author);
                  else await followsStore.follow(author, p);
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            />
          ) : null}
          {!isMe ? (
            <Button
              label={muted ? 'Reativar (deixar de silenciar)' : 'Silenciar'}
              variant="ghost"
              onPress={() => (muted ? moderation.unmute(author) : moderation.mute(author, p.display ? `${p.display} (${p.name}#${p.tag})` : `${p.name}#${p.tag}`))}
            />
          ) : null}
          {muted ? (
            <Text variant="caption" tone="secondary">
              Silenciado por você: essa pessoa não aparece no seu feed, na busca nem nas respostas. Só você sabe disso.
            </Text>
          ) : null}
          {!isMe && !following ? (
            <Text variant="micro" tone="muted">
              Seguir é só neste aparelho: ninguém (nem os supernós) fica sabendo quem você segue.
            </Text>
          ) : null}

          {isMe ? (
            <Button label="Editar meu perfil" onPress={() => router.push('/profile-edit')} />
          ) : existing?.status === 'blocked' ? (
            <Text variant="caption" tone="danger">
              Você bloqueou essa pessoa.
            </Text>
          ) : existing ? (
            <Button label="Abrir conversa" icon="chat" onPress={openChat} />
          ) : (
            <Button label={busy ? 'Buscando endereço…' : 'Conversar'} icon="chat" disabled={busy} onPress={talk} />
          )}
          {error ? (
            <Text variant="caption" tone="danger">
              {error}
            </Text>
          ) : null}
          <Text variant="micro" tone="muted">
            {p.nodes?.length ? `de ${p.nodes.join(', ')}` : 'do cache deste aparelho'} · atualizado em{' '}
            {new Date(p.ts).toLocaleDateString('pt-BR')}
          </Text>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
            <Text variant="label" tone="secondary" style={{ flex: 1 }}>
              Posts
            </Text>
            {postsLoading && posts?.length ? <InlineLoader label="atualizando" /> : null}
          </View>
          {posts === null || (postsLoading && posts.length === 0) ? (
            <NetLoader steps={['Procurando o log nos supernós', 'Conferindo a corrente de posts']} step={posts === null ? 0 : 1} />
          ) : posts.length === 0 ? (
            <Text variant="caption" tone="muted">
              Nenhum post.
            </Text>
          ) : muted ? (
            <Text variant="caption" tone="muted">
              Posts ocultos (pessoa silenciada).
            </Text>
          ) : (
            posts.filter((x) => !moderation.hides(x.author, x.text) || isMe).map((x) => <PostCard key={`${x.author}:${x.seq}`} post={x} />)
          )}
        </>
      )}
    </Screen>
  );
}
