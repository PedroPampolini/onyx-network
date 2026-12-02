import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, View } from 'react-native';

import { Avatar, Button, Card, IconButton, Input, Screen, Text, space, useTheme } from '../../../design-system';
import { feedStore, type Post } from '../../../features/feed/feed';
import { formatWhen, PostCard } from '../../../features/feed/PostCard';
import { useIdentity } from '../../../features/identity/identityStore';
import { moderation, useModeration } from '../../../features/moderation/moderation';
import { useOnyxNode } from '../../../features/node/useOnyxNode';
import { fetchProfile, usePhoto } from '../../../features/profile/profileStore';

type Reply = { author: string; seq: number; hash: string; text: string; ts: number };

/**
 * Conversa de um post (Fase 5d): o post, quantas curtidas (≈) e as respostas. Cada resposta mora no log de quem
 * respondeu; aqui ela vem do índice do post nos supernós, assinada por quem respondeu.
 */
export default function PostThreadScreen() {
  const { author, hash } = useLocalSearchParams<{ author: string; hash: string }>();
  const { color } = useTheme();
  const node = useOnyxNode();
  const [post, setPost] = useState<Post | null | undefined>(undefined);
  const [data, setData] = useState<{ likes: number; replies: Reply[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = node.state.status === 'ready';
  useModeration();
  const replies = data?.replies.filter((r) => !moderation.hides(r.author, r.text)) ?? [];
  const hiddenReplies = (data?.replies.length ?? 0) - replies.length;

  const load = useCallback(async () => {
    setError(null);
    let p = await feedStore.byHash(author, hash);
    if (!p) {
      await feedStore.loadAuthor(author).catch(() => {});
      p = await feedStore.byHash(author, hash);
    }
    setPost(p);
    if (!p) return;
    try {
      setData(await feedStore.interactions(p));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [author, hash]);
  useEffect(() => {
    load().catch(() => setPost(null));
  }, [load]);

  const send = async () => {
    if (!post) return;
    setBusy(true);
    setError(null);
    try {
      await feedStore.reply(post, text);
      setText('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.background }} behavior="padding">
      <Screen
        header={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], padding: space[4] }}>
            <IconButton icon="back" accessibilityLabel="Voltar" onPress={() => router.back()} />
            <Text variant="heading" accessibilityRole="header">
              Conversa
            </Text>
          </View>
        }>
        {post === undefined ? (
          <Text variant="caption" tone="muted">
            Carregando…
          </Text>
        ) : post === null ? (
          <Card>
            <Text variant="bodyStrong">Post não encontrado</Text>
            <Text variant="caption" tone="secondary">
              Ele pode ter sido apagado pelo autor, ou ainda não está nos supernós.
            </Text>
          </Card>
        ) : (
          <>
            <PostCard post={post} showReply={false} />
            <Text variant="caption" tone="muted">
              {data ? `≈ ${data.likes} curtida(s) · ${data.replies.length} resposta(s)` : 'Buscando interações na rede…'}
            </Text>
            {replies.map((r) => <ReplyRow key={`${r.author}:${r.seq}`} reply={r} post={post} onRemoved={load} />)}
            {hiddenReplies > 0 ? (
              <Text variant="caption" tone="muted">
                {hiddenReplies} resposta(s) oculta(s) por você (silenciados ou palavras filtradas).
              </Text>
            ) : null}
            <Card>
              <Input placeholder="Responder…" value={text} onChangeText={setText} maxLength={2000} multiline shape="box" style={{ minHeight: 72 }} />
              <Text variant="micro" tone="muted">
                Sua resposta é pública e fica no seu próprio log (assinada por você).
              </Text>
              {error ? (
                <Text variant="caption" tone="danger">
                  {error}
                </Text>
              ) : null}
              <Button label={busy ? 'Enviando…' : 'Responder'} disabled={!text.trim() || busy || !ready} onPress={send} />
            </Card>
          </>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function ReplyRow({ reply, post, onRemoved }: { reply: Reply; post: Post; onRemoved: () => void }) {
  const identity = useIdentity();
  const [who, setWho] = useState<{ title: string; handle: string; photo: string } | null>(null);
  const photo = usePhoto(who?.photo || null);
  const isMe = reply.author === identity.root;
  useEffect(() => {
    let alive = true;
    fetchProfile(reply.author)
      .then((p) => alive && setWho(p ? { title: p.display || p.name, handle: `${p.name}#${p.tag}`, photo: p.photo } : { title: 'Sem perfil', handle: '', photo: '' }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [reply.author]);
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push({ pathname: '/u/[author]', params: { author: reply.author } })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
        <Avatar name={who?.title ?? '?'} size={32} uri={photo} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {who?.title ?? '…'}
          </Text>
          <Text variant="caption" tone="muted">
            {who?.handle ? `${who.handle} · ` : ''}
            {formatWhen(reply.ts)}
          </Text>
        </View>
      </Pressable>
      <Text selectable>{reply.text}</Text>
      {isMe ? (
        <Pressable
          accessibilityRole="button"
          style={{ alignSelf: 'flex-end' }}
          onPress={() =>
            Alert.alert('Apagar sua resposta?', 'Quem já viu pode ter guardado uma cópia.', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Apagar', style: 'destructive', onPress: () => feedStore.removeReply(reply, post).then(onRemoved).catch(() => {}) },
            ])
          }>
          <Text variant="caption" tone="muted">
            Apagar
          </Text>
        </Pressable>
      ) : null}
    </Card>
  );
}
