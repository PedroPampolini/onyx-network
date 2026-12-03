import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';

import { Avatar, Button, Card, IconButton, NetLoader, Pill, Screen, ScreenHeader, Text, radius, space, typeScale, useTheme } from '../../design-system';
import { useContacts } from '../../features/contacts/useContacts';
import { useFollows } from '../../features/follows/follows';
import { moderation, useModeration } from '../../features/moderation/moderation';
import { useOnyxNode } from '../../features/node/useOnyxNode';
import { fg } from '../../features/net/activity';
import { nameProblem, normalizeName, searchNames, useAuthor, usePhoto, type Hit } from '../../features/profile/profileStore';

/**
 * Busca por nome na rede de supernós (Fase 5a): "pedro" lista todos os pedros (nome exato, sem acento e sem
 * diferenciar maiúsculas); "pedro#123456" vai direto. Os contatos aparecem primeiro, offline.
 */
export default function SearchScreen() {
  const { color } = useTheme();
  const contacts = useContacts();
  const follows = useFollows();
  useModeration();
  const node = useOnyxNode();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Nomes cujo perfil não existe nos responsáveis (registro de nome velho/órfão): não aparecem como resultado.
  const [orphans, setOrphans] = useState<Set<string>>(new Set());
  const markOrphan = useCallback((author: string) => setOrphans((o) => (o.has(author) ? o : new Set(o).add(author))), []);

  const [rawName, rawTag] = q.split('#');
  const name = normalizeName(rawName ?? '');
  const tag = (rawTag ?? '').replace(/\D/g, '');
  const problem = name ? nameProblem(name) : null;

  // Busca LOCAL (offline) nos contatos, enquanto digita.
  const local = useMemo(() => {
    if (!name) return [];
    return contacts
      .filter((c) => c.status !== 'blocked')
      .filter((c) => normalizeName(c.name).includes(name) || (c.username ?? '').includes(name))
      .slice(0, 8);
  }, [name, contacts]);

  const search = async () => {
    if (!name || problem) return;
    setBusy(true);
    setError(null);
    setHits(null);
    try {
      setHits(await fg(searchNames(name)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Mesmo nome#tag em contas diferentes: avisa (o app não escolhe uma em silêncio).
  const matching = (hits ?? []).filter((h) => !tag || h.tag.startsWith(tag));
  const valid = matching.filter((h) => !orphans.has(h.author));
  const shown = valid.filter((h) => !moderation.hides(h.author));
  const hiddenCount = valid.length - shown.length;
  // Primeiro quem é contato ou é seguido (a lista de quem os outros seguem não é pública, então não dá para usar "seguido por quem você segue").
  const known = (root: string) => Number(!!contacts.find((c) => c.root === root)) + Number(follows.some((f) => f.root === root));
  const ordered = [...shown].sort((a, b) => known(b.author) - known(a.author));
  const dupTags = new Set(shown.map((h) => h.tag).filter((t, i, a) => a.indexOf(t) !== i));

  return (
    <Screen withTabBar header={<ScreenHeader title="Buscar" right={<Pill label={node.state.status === 'ready' ? 'rede' : 'conectando…'} dot dotActive={node.state.status === 'ready'} />} />}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space[2],
          minHeight: 52,
          paddingLeft: space[4],
          paddingRight: space[1],
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: color.borderStrong,
          backgroundColor: color.surface,
        }}>
        <TextInput
          accessibilityLabel="Buscar por nome"
          value={q}
          onChangeText={(v) => {
            setQ(v);
            setHits(null);
            setError(null);
          }}
          onSubmitEditing={search}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="nome ou nome#123456"
          placeholderTextColor={color.textMuted}
          selectionColor={color.text}
          style={[typeScale.body, { flex: 1, color: color.text, paddingVertical: space[2] }]}
        />
        <IconButton icon="search" variant="solid" size={44} accessibilityLabel="Buscar" onPress={search} disabled={!name || !!problem || busy} />
      </View>
      {q && problem ? (
        <Text variant="caption" tone="muted">
          Nome: {problem}.
        </Text>
      ) : null}

      {local.length > 0 ? (
        <Card style={{ gap: 0, paddingVertical: space[1] }}>
          <Text variant="label" tone="secondary" style={{ paddingVertical: space[2] }}>
            Seus contatos
          </Text>
          {local.map((c) => (
            <Pressable
              key={c.root}
              accessibilityRole="button"
              accessibilityLabel={`Perfil de ${c.name}`}
              onPress={() => router.push({ pathname: '/u/[author]', params: { author: c.root } })}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}>
              <ContactAvatar root={c.root} name={c.name} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {c.name}
                </Text>
                {c.username ? (
                  <Text variant="caption" tone="muted">
                    {c.username}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          ))}
        </Card>
      ) : null}

      {name && !problem && !hits && !busy && !error ? (
        <Text variant="caption" tone="muted">
          Toque em buscar para procurar "{name}" na rede (nome exato; acentos e maiúsculas não importam).
        </Text>
      ) : null}
      {busy ? (
        <NetLoader label={`Procurando "${name}" nos supernós…`} detail="pelo Tor pode levar alguns segundos" />
      ) : null}
      {error ? (
        <Card>
          <Text variant="bodyStrong">Não foi possível buscar</Text>
          <Text variant="caption" tone="secondary">
            {error}. Você ainda pode adicionar a pessoa pelo QR code.
          </Text>
          <Button label="Escanear QR code" variant="secondary" onPress={() => router.push('/contacts/add')} />
        </Card>
      ) : null}

      {hits && ordered.length === 0 ? (
        <Card>
          <Text tone="secondary">Ninguém com o nome "{name}"{tag ? `#${tag}` : ''}.</Text>
        </Card>
      ) : null}
      {matching.length > valid.length ? (
        <Text variant="caption" tone="muted">
          {matching.length - valid.length} nome(s) sem perfil válido na rede (ocultos).
        </Text>
      ) : null}
      {hiddenCount > 0 ? (
        <Text variant="caption" tone="muted">
          {hiddenCount} resultado(s) oculto(s) (silenciados ou bloqueados).
        </Text>
      ) : null}
      {ordered.length > 0 ? (
        <Card style={{ gap: 0, paddingVertical: space[1] }}>
          <Text variant="label" tone="secondary" style={{ paddingVertical: space[2] }}>
            Na rede · {ordered.length}
          </Text>
          {ordered.map((h) => (
            <HitRow key={h.author} hit={h} onMissing={markOrphan} dup={dupTags.has(h.tag)} isContact={!!contacts.find((c) => c.root === h.author)} isFollowing={follows.some((f) => f.root === h.author)} />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

function HitRow({ hit, dup, isContact, isFollowing, onMissing }: { hit: Hit; dup: boolean; isContact: boolean; isFollowing: boolean; onMissing: (author: string) => void }) {
  const a = useAuthor(hit.author, hit.name);
  useEffect(() => {
    if (a.state === 'missing') onMissing(hit.author);
  }, [a.state, hit.author, onMissing]);
  const photo = usePhoto(a.photo || null);
  const title = a.state === 'ok' ? a.title : hit.name;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Perfil de ${title}`}
      onPress={() => router.push({ pathname: '/u/[author]', params: { author: hit.author, ...(dup ? { dup: '1' } : {}) } })}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}>
      <Avatar name={title} size={40} uri={photo} />
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone={dup ? 'danger' : 'muted'}>
          {hit.name}#{hit.tag}
          {isContact ? ' · seu contato' : ''}
          {isFollowing ? ' · seguindo' : ''}
          {dup ? ' · nome repetido, confira' : ''}
        </Text>
      </View>
    </Pressable>
  );
}

/** Foto do contato, se ele tiver perfil público (do cache; busca na rede só se faltar). */
function ContactAvatar({ root, name }: { root: string; name: string }) {
  const a = useAuthor(root, name);
  const photo = usePhoto(a.photo || null);
  return <Avatar name={name} size={36} uri={photo} />;
}
