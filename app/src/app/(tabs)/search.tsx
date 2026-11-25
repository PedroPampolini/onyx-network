import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { fingerprint } from '../../../modules/onyx-tor';
import { Avatar, Button, Card, IconButton, Pill, Screen, ScreenHeader, Text, radius, space, typeScale, useTheme } from '../../design-system';
import { contactsStore, useContacts } from '../../features/contacts/useContacts';
import { useIdentity } from '../../features/identity/identityStore';
import {
  USERNAME_RE,
  searchUsername,
  supernode,
  useLogAlarm,
  useSupernodeStatus,
  type SearchResult,
} from '../../features/supernode/supernode';
import { UsernameInput } from '../../features/supernode/UsernameInput';

/** Busca por @username no supernó. Se ele estiver offline, o QR code continua funcionando. */
export default function SearchScreen() {
  const { color } = useTheme();
  const identity = useIdentity();
  const contacts = useContacts();
  const sn = useSupernodeStatus();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alarm = useLogAlarm();

  // Busca LOCAL (offline): pedaço do @username ou do nome dos seus contatos, enquanto digita.
  const local = useMemo(() => {
    if (!q) return [];
    return contacts
      .filter((c) => c.status !== 'blocked')
      .filter((c) => (c.username ?? '').includes(q) || normalizeName(c.name).includes(q))
      .slice(0, 8);
  }, [q, contacts]);

  const search = async (force = false) => {
    if (!USERNAME_RE.test(q)) return;
    setBusy(true);
    setError(null);
    if (force) setResult(null);
    try {
      setResult(await searchUsername(q, { force }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const found = result?.kind === 'found' ? result : null;
  const existing = found?.card ? contacts.find((c) => c.root === found.card!.root) : undefined;
  const isMe = !!found?.card && found.card.root === identity.root;

  return (
    <Screen
      withTabBar
      header={
        <ScreenHeader
          title="Buscar"
          right={<Pill label={snLabel(sn)} dot dotActive={sn === 'online'} />}
        />
      }>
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
        <Text variant="heading" tone="muted">
          @
        </Text>
        <UsernameInput
          accessibilityLabel="Buscar username"
          value={q}
          onChangeValue={(v) => {
            setQ(v);
            setResult(null);
            setError(null);
          }}
          onSubmitEditing={() => search()}
          returnKeyType="search"
          placeholder="username"
          style={typeScale.body}
        />
        <IconButton icon="search" variant="solid" size={44} accessibilityLabel="Buscar" onPress={() => search()} disabled={!USERNAME_RE.test(q) || busy} />
      </View>

      {alarm ? (
        <Card style={{ borderColor: color.danger }}>
          <Text variant="bodyStrong" tone="danger">
            Alerta de segurança no supernó
          </Text>
          <Text variant="caption" tone="secondary">
            {alarm}. O app deixou de confiar nas respostas de username desse supernó. Contatos e conversas continuam
            funcionando normalmente.
          </Text>
        </Card>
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
              accessibilityLabel={`Conversa com ${c.name}`}
              onPress={() => router.push({ pathname: '/chat/[root]', params: { root: c.root } })}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space[3], paddingVertical: space[2], opacity: pressed ? 0.7 : 1 })}>
              <Avatar name={c.name} size={36} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {c.name}
                </Text>
                {c.username ? (
                  <Text variant="caption" tone="muted">
                    @{c.username}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          ))}
        </Card>
      ) : null}

      {q && USERNAME_RE.test(q) && !result && !busy && !error ? (
        <Text variant="caption" tone="muted">
          Toque em buscar para procurar @{q} no supernó (nome exato).
        </Text>
      ) : null}

      {!supernode ? (
        <Card>
          <Text tone="secondary">Busca indisponível: supernó não configurado neste build. Use o QR code.</Text>
        </Card>
      ) : null}

      {busy ? (
        <Text variant="caption" tone="muted">
          Buscando…
        </Text>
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

      {result?.kind === 'contact' ? (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
            <Avatar name={result.contact.name} size={48} />
            <View style={{ flex: 1 }}>
              <Text variant="bodyStrong">{result.contact.name}</Text>
              <Text variant="caption" tone="secondary">
                @{result.contact.username} · já é seu contato
              </Text>
            </View>
          </View>
          <Button
            label="Abrir conversa"
            icon="chat"
            onPress={() => router.push({ pathname: '/chat/[root]', params: { root: result.contact.root } })}
          />
        </Card>
      ) : null}

      {result?.kind === 'not-found' ? (
        <Card>
          <Text tone="secondary">Ninguém registrou @{q}.</Text>
          <SourceLine result={result} onRefresh={() => search(true)} />
        </Card>
      ) : null}

      {found ? (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
            <Avatar name={found.card?.name || found.username} size={48} />
            <View style={{ flex: 1 }}>
              <Text variant="bodyStrong">{found.card?.name || 'Sem nome'}</Text>
              <Text variant="caption" tone="secondary">
                @{found.username} · verificado
              </Text>
            </View>
            <Pill size="sm" icon="shield" label="no log" />
          </View>
          {found.card ? (
            <Text variant="mono" tone="muted">
              {fingerprint(found.card.root)}
            </Text>
          ) : null}
          {isMe ? (
            <Text variant="caption" tone="muted">
              Esse é você.
            </Text>
          ) : existing?.status === 'blocked' ? (
            <View style={{ gap: space[2] }}>
              <Text variant="caption" tone="danger">
                Você bloqueou essa pessoa.
              </Text>
              <Button
                label="Desbloquear"
                variant="secondary"
                onPress={async () => {
                  await contactsStore.setStatus(existing.root, 'accepted');
                  router.push({ pathname: '/chat/[root]', params: { root: existing.root } });
                }}
              />
            </View>
          ) : existing ? (
            <Button label="Abrir conversa" icon="chat" onPress={() => router.push({ pathname: '/chat/[root]', params: { root: existing.root } })} />
          ) : found.cardText ? (
            <Button
              label="Adicionar contato"
              icon="plus"
              onPress={async () => {
                try {
                  const c = await contactsStore.addFromCard(found.cardText!, identity.root, found.username);
                  router.push({ pathname: '/chat/[root]', params: { root: c.root } });
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            />
          ) : (
            <Text variant="caption" tone="muted">
              Esse username existe, mas a pessoa ainda não se conectou ao supernó para publicar o endereço. Peça o QR
              code a ela.
            </Text>
          )}
          <SourceLine result={found} onRefresh={() => search(true)} />
        </Card>
      ) : null}
    </Screen>
  );
}

/** De onde veio o resultado (cache/supernó) e quando; permite forçar nova consulta. */
function SourceLine({ result, onRefresh }: { result: Extract<SearchResult, { source: string }>; onRefresh: () => void }) {
  const ago = formatAgo(Date.now() - result.fetchedAt);
  const text =
    result.source === 'supernode'
      ? 'do supernó, agora'
      : result.source === 'cache'
        ? `do cache · ${ago}`
        : `supernó indisponível · resultado de ${ago}, pode estar desatualizado`;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[2] }}>
      <Text variant="micro" tone={result.source === 'stale-cache' ? 'danger' : 'muted'} style={{ flex: 1 }}>
        {text}
      </Text>
      {result.source !== 'supernode' ? <Button label="Atualizar" variant="ghost" onPress={onRefresh} style={{ minHeight: 36 }} /> : null}
    </View>
  );
}

function formatAgo(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `há ${h} h` : `há ${Math.round(h / 24)} d`;
}

/** "Pedro Silva" -> "pedrosilva" (sem acentos), para casar com o texto do campo de busca. */
function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
}

function snLabel(s: ReturnType<typeof useSupernodeStatus>) {
  return { unconfigured: 'sem supernó', idle: 'supernó', connecting: 'conectando…', online: 'supernó online', offline: 'supernó offline' }[s];
}
