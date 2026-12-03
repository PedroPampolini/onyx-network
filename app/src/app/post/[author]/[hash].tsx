import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, View } from 'react-native';

import { Avatar, Button, Card, IconButton, InlineLoader, Input, NetLoader, Screen, Text, space, useTheme } from '../../../design-system';
import { feedStore, useInteractions, type Post, type Reply } from '../../../features/feed/feed';
import { formatWhen, PostCard } from '../../../features/feed/PostCard';
import { useIdentity } from '../../../features/identity/identityStore';
import { moderation, useModeration } from '../../../features/moderation/moderation';
import { fg } from '../../../features/net/activity';
import { useOnyxNode } from '../../../features/node/useOnyxNode';
import { useAuthor, usePhoto } from '../../../features/profile/profileStore';

/**
 * Conversa de um post (Fase 5d): o post, quantas curtidas (≈) e as respostas. Cada resposta mora no log de quem
 * respondeu; aqui ela vem do índice do post nos supernós, assinada por quem respondeu. Mostra na hora o que já está
 * em cache (o feed adianta isso com a rede ociosa) e atualiza pela rede.
 */
export default function PostThreadScreen() {
  const { author, hash } = useLocalSearchParams<{ author: string; hash: string }>();
  const { color } = useTheme();
  const node = useOnyxNode();
  const [post, setPost] = useState<Post | null | undefined>(undefined);
  const [postStep, setPostStep] = useState(0);
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = node.state.status === 'ready';
  const data = useInteractions(post);
  useModeration();
  const replies = data?.replies.filter((r) => !moderation.hides(r.author, r.text)) ?? [];
  const hiddenReplies = (data?.replies.length ?? 0) - replies.length;

  const loadRefs = useCallback(async (p: Post) => {
    setLoadingRefs(true);
    setError(null);
    try {
      await fg(feedStore.fetchRefs(p));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingRefs(false);
    }
  }, []);

  const load = useCallback(async () => {
    setError(null);
    let p = await feedStore.byHash(author, hash);
    if (!p) {
      setPostStep(0);
      await fg(feedStore.loadAuthor(author)).catch(() => {});
      setPostStep(1);
      p = await feedStore.byHash(author, hash);
    }
    setPost(p);
    if (p && !p.pending) await loadRefs(p);
  }, [author, hash, loadRefs]);
  useEffect(() => {
    load().catch(() => setPost(null));
  }, [load]);

  const send = async () => {
    if (!post) return;
    setBusy(true);
    setError(null);
    try {
      // Só assina (rápido); a fila de envio publica em segundo plano. A resposta já aparece aqui como "enviando".
      await feedStore.reply(post, text);
      setText('');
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
              Post
            </Text>
          </View>
        }>
        {post === undefined ? (
          <NetLoader steps={['Procurando o log do autor nos supernós', 'Conferindo as assinaturas']} step={postStep} />
        ) : post === null ? (
          <Card>
            <Text variant="bodyStrong">Post não encontrado</Text>
            <Text variant="caption" tone="secondary">
              Ele pode ter sido apagado pelo autor, ou ainda não está nos supernós.
            </Text>
          </Card>
        ) : (
          <>
            <PostCard post={post} inThread />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingHorizontal: space[1] }}>
              <Text variant="label" tone="secondary" style={{ flex: 1 }}>
                {data ? `Respostas · ${data.replies.length}` : 'Respostas'}
              </Text>
              {loadingRefs ? <InlineLoader label={data?.at ? 'atualizando' : 'buscando'} /> : null}
            </View>
            {replies.map((r) => <ReplyRow key={`${r.author}:${r.seq}`} reply={r} post={post} />)}
            {data && !loadingRefs && data.replies.length === 0 ? (
              <Text variant="caption" tone="muted">
                Nenhuma resposta ainda.
              </Text>
            ) : null}
            {hiddenReplies > 0 ? (
              <Text variant="caption" tone="muted">
                {hiddenReplies} resposta(s) oculta(s) por você (silenciados ou palavras filtradas).
              </Text>
            ) : null}
            {error ? (
              <Pressable onPress={() => loadRefs(post)}>
                <Text variant="caption" tone="danger">
                  Não deu para buscar as respostas ({error}). Toque para tentar de novo.
                </Text>
              </Pressable>
            ) : null}
            <Card>
              <Input placeholder="Responder…" value={text} onChangeText={setText} maxLength={2000} multiline shape="box" style={{ minHeight: 72 }} />
              <Text variant="micro" tone="muted">
                Sua resposta é pública e fica no seu próprio log (assinada por você). Ela vai para a rede em segundo plano.
              </Text>
              <Button label={busy ? 'Assinando…' : 'Responder'} disabled={!text.trim() || busy || !ready} onPress={send} />
            </Card>
          </>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function ReplyRow({ reply, post }: { reply: Reply; post: Post }) {
  const identity = useIdentity();
  const who = useAuthor(reply.author);
  const photo = usePhoto(who.photo || null);
  const isMe = reply.author === identity.root;
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push({ pathname: '/u/[author]', params: { author: reply.author } })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
        <Avatar name={who.title} size={32} uri={photo} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {who.title}
          </Text>
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {who.handle ? `${who.handle} · ` : ''}
            {reply.pending ? 'enviando…' : formatWhen(reply.ts)}
          </Text>
        </View>
      </Pressable>
      <Text selectable>{reply.text}</Text>
      {isMe ? (
        <Pressable
          accessibilityRole="button"
          style={{ alignSelf: 'flex-end' }}
          hitSlop={8}
          onPress={() =>
            Alert.alert('Apagar sua resposta?', 'Quem já viu pode ter guardado uma cópia.', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Apagar', style: 'destructive', onPress: () => feedStore.removeReply(reply, post).catch((e) => Alert.alert('Não deu para apagar', String(e?.message ?? e))) },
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
