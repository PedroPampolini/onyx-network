import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Pressable, View } from 'react-native';

import { Avatar, Card, Icon, Pill, Text, space, useTheme } from '../../design-system';
import { useFollows } from '../follows/follows';
import { useIdentity } from '../identity/identityStore';
import { useAuthor as useAnyAuthor, useMyProfile, usePhoto, type AuthorInfo } from '../profile/profileStore';
import { feedStore, useInteractions, useSendState, type Post } from './feed';

/** Nome, nome#tag e foto do autor: eu (perfil local), quem eu sigo (retrato salvo) ou o perfil lido da rede. */
function useAuthor(root: string): AuthorInfo {
  const identity = useIdentity();
  const { profile } = useMyProfile();
  const follows = useFollows();
  const isMe = root === identity.root;
  const f = follows.find((x) => x.root === root);
  const net = useAnyAuthor(isMe ? '' : root, f ? f.display || f.name : null);
  if (isMe) return { title: profile?.display || identity.name || 'Você', handle: profile ? `${profile.name}#${profile.tag}` : 'você', photo: profile?.photo ?? '', state: 'ok' };
  if (f && net.state !== 'ok') return { title: f.display || f.name, handle: `${f.name}#${f.tag}`, photo: f.photo, state: 'ok' };
  return net;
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

export const openThread = (post: Pick<Post, 'author' | 'hash'>) => router.push({ pathname: '/post/[author]/[hash]', params: { author: post.author, hash: post.hash } });

/**
 * Card de post. Tocar no texto abre a conversa (post + respostas); tocar no autor abre o perfil.
 * `inThread`: dentro da própria conversa (não abre de novo).
 */
export function PostCard({ post, inThread = false }: { post: Post; inThread?: boolean }) {
  const { color } = useTheme();
  const identity = useIdentity();
  const a = useAuthor(post.author);
  const photo = usePhoto(a.photo || null);
  const isMe = post.author === identity.root;
  const data = useInteractions(post);
  const send = useSendState();

  const confirmDelete = () =>
    Alert.alert(
      'Apagar este post?',
      'Ele some do seu perfil, do feed de quem te segue e dos supernós. Mas quem já viu pode ter guardado uma cópia.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Apagar', style: 'destructive', onPress: () => feedStore.remove(post).catch((e) => Alert.alert('Não deu para apagar', String(e?.message ?? e))) },
      ],
    );

  const replies = data?.replies.length ?? 0;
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
        {post.pending ? (
          <Pill size="sm" label={send.sending ? 'enviando…' : send.lastError ? 'aguardando rede' : 'na fila'} />
        ) : (
          <Pill size="sm" icon="shield" label="assinado" />
        )}
      </Pressable>
      <Pressable
        accessibilityRole={inThread ? 'text' : 'button'}
        accessibilityHint={inThread ? undefined : 'Abre o post com as respostas'}
        disabled={inThread}
        onPress={() => openThread(post)}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
        <Text style={{ color: color.text }} selectable={inThread}>
          {post.text}
        </Text>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2] }}>
        <LikeButton post={post} count={data?.likes ?? null} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={inThread ? `${replies} resposta(s)` : 'Ver conversa e responder'}
          disabled={inThread}
          onPress={() => openThread(post)}
          hitSlop={6}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space[2], paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
          <Icon name="chat" size={18} color={color.textMuted} />
          {replies > 0 ? (
            <Text variant="caption" tone="muted">
              {replies}
            </Text>
          ) : null}
        </Pressable>
        <View style={{ flex: 1 }} />
        {isMe ? (
          <Pressable accessibilityRole="button" onPress={confirmDelete} hitSlop={8}>
            <Text variant="caption" tone="muted">
              Apagar
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}

/**
 * Curtir/descurtir. A curtida é uma entrada no MEU log + um "ref" no índice do post (vai pela fila de envio).
 * Curtido = coração escuro PREENCHIDO dentro de um círculo claro, com um "pulo" ao marcar (só o ícone, sem
 * texto). A contagem fica fora do círculo, como a das respostas.
 */
function LikeButton({ post, count }: { post: Post; count: number | null }) {
  const { color } = useTheme();
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  const pop = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    let alive = true;
    feedStore
      .myLike(post)
      .then((l) => alive && setLiked(!!l))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [post, count]);

  const toggle = async () => {
    const next = !liked;
    setBusy(true);
    setLiked(next);
    if (next) {
      pop.setValue(0.6);
      Animated.spring(pop, { toValue: 1, friction: 3, tension: 160, useNativeDriver: true }).start();
    }
    try {
      if (next) await feedStore.like(post);
      else await feedStore.unlike(post);
    } catch (e) {
      setLiked(!next);
      Alert.alert('Não deu agora', String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const fg = liked ? color.onPrimary : color.textMuted;
  const SIZE = 36;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={liked ? 'Descurtir' : 'Curtir'}
        accessibilityState={{ selected: liked, busy }}
        disabled={busy}
        onPress={toggle}
        hitSlop={6}
        style={({ pressed }) => ({
          width: SIZE,
          height: SIZE,
          borderRadius: SIZE / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: liked ? color.primary : 'transparent',
          borderWidth: 1,
          borderColor: liked ? color.primary : color.border,
          opacity: pressed ? 0.7 : 1,
        })}>
        <Animated.View style={{ transform: [{ scale: pop }] }}>
          <Icon name="heart" size={18} color={fg} filled={liked} strokeWidth={liked ? 2 : 1.6} />
        </Animated.View>
      </Pressable>
      {count ? (
        <Text variant="caption" tone="muted" accessibilityLabel={`${count} curtida(s)`}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

