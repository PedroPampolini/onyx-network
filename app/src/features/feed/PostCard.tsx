import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, Pressable, View } from 'react-native';

import { Avatar, Card, IconButton, Pill, Text, space, useTheme } from '../../design-system';
import { useFollows } from '../follows/follows';
import { useIdentity } from '../identity/identityStore';
import { fetchProfile, useMyProfile, usePhoto } from '../profile/profileStore';
import { feedStore, type Post } from './feed';

type AuthorInfo = { title: string; handle: string; photo: string };

/** Nome, nome#tag e foto do autor: eu (perfil local), quem eu sigo (retrato salvo) ou o perfil lido da rede. */
function useAuthor(root: string): AuthorInfo {
  const identity = useIdentity();
  const { profile } = useMyProfile();
  const follows = useFollows();
  const [other, setOther] = useState<AuthorInfo | null>(null);
  const isMe = root === identity.root;
  const f = follows.find((x) => x.root === root);
  useEffect(() => {
    if (isMe || f) return;
    let alive = true;
    fetchProfile(root)
      .then((p) => alive && p && setOther({ title: p.display || p.name, handle: `${p.name}#${p.tag}`, photo: p.photo }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [root, isMe, f]);
  if (isMe) return { title: profile?.display || identity.name || 'Você', handle: profile ? `${profile.name}#${profile.tag}` : 'você', photo: profile?.photo ?? '' };
  if (f) return { title: f.display || f.name, handle: `${f.name}#${f.tag}`, photo: f.photo };
  return other ?? { title: 'Carregando…', handle: '', photo: '' };
}

export function formatWhen(ts: number, now = Date.now()): string {
  const min = Math.round((now - ts) / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d} d` : new Date(ts).toLocaleDateString('pt-BR');
}

export function PostCard({ post, showReply = true }: { post: Post; showReply?: boolean }) {
  const { color } = useTheme();
  const identity = useIdentity();
  const a = useAuthor(post.author);
  const photo = usePhoto(a.photo || null);
  const isMe = post.author === identity.root;

  const confirmDelete = () =>
    Alert.alert(
      'Apagar este post?',
      'Ele some do seu perfil, do feed de quem te segue e dos supernós. Mas quem já viu pode ter guardado uma cópia.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Apagar', style: 'destructive', onPress: () => feedStore.remove(post).catch((e) => Alert.alert('Não deu para apagar', String(e?.message ?? e))) },
      ],
    );

  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Perfil de ${a.title}`}
        onPress={() => router.push({ pathname: '/u/[author]', params: { author: post.author } })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
        <Avatar name={a.title} uri={photo} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {a.title}
          </Text>
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {a.handle ? `${a.handle} · ` : ''}
            {formatWhen(post.ts)}
          </Text>
        </View>
        {post.pending ? <Pill size="sm" label="aguardando rede" /> : <Pill size="sm" icon="shield" label="assinado" />}
      </Pressable>
      <Text style={{ color: color.text }} selectable>
        {post.text}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
        <LikeButton post={post} />
        {showReply ? (
          <IconButton
            icon="chat"
            accessibilityLabel="Responder / ver conversa"
            size={36}
            variant="plain"
            onPress={() => router.push({ pathname: '/post/[author]/[hash]', params: { author: post.author, hash: post.hash } })}
          />
        ) : null}
        <View style={{ flex: 1 }} />
        {isMe ? (
          <Pressable accessibilityRole="button" onPress={confirmDelete}>
            <Text variant="caption" tone="muted">
              Apagar
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}

/** Curtir/descurtir. A curtida é uma entrada no MEU log + um "ref" no índice do post. */
function LikeButton({ post }: { post: Post }) {
  const v = useSyncExternalStore(feedStore.subscribe, feedStore.getVersion);
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    feedStore
      .myLike(post)
      .then((l) => alive && setLiked(!!l))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [post, v]);
  return (
    <IconButton
      icon="heart"
      accessibilityLabel={liked ? 'Descurtir' : 'Curtir'}
      accessibilityState={{ selected: liked }}
      size={36}
      variant={liked ? 'active' : 'plain'}
      disabled={busy}
      onPress={async () => {
        setBusy(true);
        setLiked(!liked);
        try {
          if (liked) await feedStore.unlike(post);
          else await feedStore.like(post);
        } catch (e) {
          setLiked(liked);
          Alert.alert('Não deu agora', String((e as Error)?.message ?? e));
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}
