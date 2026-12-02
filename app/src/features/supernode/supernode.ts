import Constants from 'expo-constants';
import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

import { OnyxTor, type VerifiedCard } from '../../../modules/onyx-tor';
import { contactsStore, type Contact } from '../contacts/useContacts';
import { identityStore } from '../identity/identityStore';
import { getCachedLookup, pruneLookupCache, putCachedLookup, type CachedLookup } from './lookupCache';

/**
 * Cliente do supernó (ADR 0004/0014). O supernó é OPCIONAL: tudo aqui pode
 * falhar com "supernó offline" e a UI precisa seguir funcionando.
 *
 * Configuração em app.json → expo.extra.supernode = { onion, registryKey }.
 * A raiz da identidade do supernó É a chave do cartório (registryKey).
 */
type SupernodeConfig = { onion: string; registryKey: string };

const raw = (Constants.expoConfig?.extra as { supernode?: Partial<SupernodeConfig> } | undefined)?.supernode;
export const supernode: SupernodeConfig | null =
  raw?.onion && raw?.registryKey && /^[a-z2-7]{56}$/.test(raw.onion) ? { onion: raw.onion, registryKey: raw.registryKey } : null;

// O nativo precisa da chave do cartório (verificar @username em cartões, inclusive offline via QR)
// e do .onion do supernó (mailbox para mensagens a quem está offline — ADR 0016).
OnyxTor?.setSupernode(supernode?.onion ?? null, supernode?.registryKey ?? null);

/**
 * Sementes da rede de supernós (ADR 0020): app.json → expo.extra.supernode.seeds (lista de .onion).
 * Qualquer supernó serve de entrada; os outros são descobertos. Sem lista, o supernó configurado é a semente.
 */
const rawSeeds = (raw as { seeds?: unknown } | undefined)?.seeds;
export const netSeeds: string[] = [
  ...(Array.isArray(rawSeeds) ? rawSeeds.filter((s): s is string => typeof s === 'string') : []),
  ...(supernode ? [supernode.onion] : []),
]
  .map((s) => s.trim().replace(/\.onion$/, ''))
  .filter((s, i, a) => /^[a-z2-7]{56}$/.test(s) && a.indexOf(s) === i);
try {
  OnyxTor?.netSetSeeds(netSeeds);
} catch {
  // APK antigo sem a rede (Fase 5.0b): segue só com o supernó fixo.
}

export type SupernodeStatus = 'unconfigured' | 'idle' | 'connecting' | 'online' | 'offline';

let status: SupernodeStatus = supernode ? 'idle' : 'unconfigured';
const listeners = new Set<() => void>();
const setStatus = (s: SupernodeStatus) => {
  if (s === status) return;
  status = s;
  listeners.forEach((l) => l());
};

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
const pending = new Map<string, Pending>();

function rejectAll(reason: string) {
  for (const [rid, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
    pending.delete(rid);
  }
}

if (OnyxTor && supernode) {
  OnyxTor.addListener('onFrame', (e) => {
    if (e.root !== supernode.registryKey) return;
    let f: { t?: string; rid?: string; ok?: boolean; result?: unknown; error?: string };
    try {
      f = JSON.parse(e.frame);
    } catch {
      return;
    }
    if (f.t !== 'rpc-r' || !f.rid) return;
    const p = pending.get(f.rid);
    if (!p) return;
    pending.delete(f.rid);
    clearTimeout(p.timer);
    if (f.ok) p.resolve(f.result);
    else p.reject(new Error(f.error || 'erro no supernó'));
  });
  OnyxTor.addListener('onPeer', (e) => {
    if (e.root !== supernode.registryKey) return;
    if (e.state === 'open') setStatus('online');
    else if (e.state === 'connecting' || e.state === 'retrying') setStatus('connecting');
    else if (e.state === 'failed') {
      setStatus('offline');
      rejectAll('supernó offline — tente mais tarde');
    } else if (e.state === 'closed') setStatus('idle');
  });
}

let ridCounter = 0;

/** Chamada RPC ao supernó (abre a sessão se preciso). */
export function rpc<T = any>(op: string, args: object = {}, timeoutMs = 120_000): Promise<T> {
  if (!OnyxTor || !supernode) return Promise.reject(new Error('supernó não configurado neste build'));
  const rid = `${Date.now().toString(36)}-${++ridCounter}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(rid);
      reject(new Error('supernó não respondeu a tempo'));
    }, timeoutMs);
    pending.set(rid, { resolve, reject, timer });
    if (status !== 'online') setStatus('connecting');
    OnyxTor!.sendFrame(supernode.registryKey, supernode.onion, JSON.stringify({ t: 'rpc', rid, op, args })).catch((e) => {
      pending.delete(rid);
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

export function useSupernodeStatus(): SupernodeStatus {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
}

// ------------------------------------------------------------------ @username

/** Mesma regra do cartório: minúsculas, a-z 0-9 _, 3 a 20. Aplicada enquanto o usuário digita. */
export const sanitizeUsernameInput = (t: string) => t.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

type Sth = { size: number; root: string; ts: number; sig: string };

async function assertInLog(cert: string, proof: string[], sth: Sth, expectedRoot?: string) {
  const v = await OnyxTor!.verifyUsernameInLog(cert, proof, sth.size, sth.root, sth.ts, sth.sig);
  if (!v.inLog) throw new Error('o supernó não provou que o nome está no log público');
  if (expectedRoot && v.root !== expectedRoot) throw new Error('certificado aponta para outra identidade');
  await checkLogConsistency(sth); // sth já teve a assinatura conferida acima
  return v;
}

// ------------------------------------------------------- consistência do log
//
// O app guarda o maior tree head que já viu. A cada tree head novo, exige do supernó uma prova
// de que um log é extensão do outro (RFC 6962). Se o cartório reescrever o passado (ex.: dar um
// nome antigo para outra pessoa), a prova falha e o app passa a alertar e desconfiar dele.
// Por chave de cartório: trocar de cartório (novo registryKey) começa um acompanhamento novo.
const STH_KEY = `onyx.registry.sth.${supernode?.registryKey ?? 'none'}`;
const ALARM_KEY = `onyx.registry.alarm.${supernode?.registryKey ?? 'none'}`;

/**
 * Esquece o log acompanhado e o alerta. Chamado ao apagar a identidade — no desenvolvimento,
 * zerar o banco do supernó é (corretamente) visto como log reescrito. Ver skill limpar-ambiente-dev.
 */
export function forgetRegistryTracking() {
  try {
    Storage.removeItemSync(STH_KEY);
    Storage.removeItemSync(ALARM_KEY);
  } catch {
    /* ignore */
  }
  logAlarm = null;
  alarmListeners.forEach((l) => l());
}

function readJson<T>(key: string): T | null {
  try {
    const v = Storage.getItemSync(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

let logAlarm: string | null = readJson<{ reason: string }>(ALARM_KEY)?.reason ?? null;
const alarmListeners = new Set<() => void>();

function raiseAlarm(reason: string): never {
  logAlarm = reason;
  try {
    Storage.setItemSync(ALARM_KEY, JSON.stringify({ reason, at: Date.now() }));
  } catch {
    /* ignore */
  }
  alarmListeners.forEach((l) => l());
  throw new Error(`ALERTA DE SEGURANÇA: ${reason}`);
}

/** Alerta persistente: o supernó apresentou um log inconsistente. */
export function useLogAlarm(): string | null {
  return useSyncExternalStore(
    (l) => {
      alarmListeners.add(l);
      return () => alarmListeners.delete(l);
    },
    () => logAlarm,
  );
}

async function checkLogConsistency(sth: Sth) {
  if (logAlarm) throw new Error(`ALERTA DE SEGURANÇA: ${logAlarm}`);
  const last = readJson<Sth>(STH_KEY);
  const save = (s: Sth) => Storage.setItemSync(STH_KEY, JSON.stringify(s));
  if (!last) return save(sth);
  if (sth.size === last.size) {
    if (sth.root !== last.root) raiseAlarm('o cartório mostrou duas versões diferentes do mesmo log');
    return;
  }
  const [older, newer] = sth.size > last.size ? [last, sth] : [sth, last];
  const r = await rpc<{ proof: string[]; sth: Sth }>('log.consistency', { first: older.size, second: newer.size });
  if (r.sth.size !== newer.size || r.sth.root !== newer.root) raiseAlarm('o cartório mostrou duas versões diferentes do log');
  const ok = await OnyxTor!.verifyLogConsistency(older.size, older.root, r.sth.size, r.sth.root, r.sth.ts, r.sth.sig, r.proof);
  if (!ok) raiseAlarm('o log do cartório foi reescrito (prova de consistência inválida)');
  if (newer === sth) save(sth);
}

export async function checkUsername(username: string): Promise<{ username: string; available: boolean; reason?: string }> {
  return rpc('uname.check', { username });
}

/** Registra e salva o certificado (verificado + presente no log) na identidade local. */
export async function registerUsername(username: string, myRoot: string): Promise<string> {
  const r = await rpc<{ cert: string; proof: string[]; sth: Sth }>('uname.register', { username });
  const v = await assertInLog(r.cert, r.proof, r.sth, myRoot);
  await OnyxTor!.setUsernameCert(r.cert);
  return v.username;
}

/** Recupera o certificado já emitido para esta identidade (ex.: após restaurar a frase). */
export async function recoverUsername(): Promise<string | null> {
  const r = await rpc<{ cert: string | null }>('uname.mine');
  if (!r.cert) return null;
  await OnyxTor!.setUsernameCert(r.cert);
  return OnyxTor!.identityStatus().username ?? null;
}

export type LookupResult =
  | { found: false }
  | { found: true; username: string; card: VerifiedCard | null; cardText: string | null };

/** Busca @username. O cartão (se houver) é verificado e precisa bater com o certificado. */
export async function lookupUsername(username: string): Promise<LookupResult> {
  const r = await rpc<{ found?: false; username?: string; cert?: string; card?: string | null; proof?: string[]; sth?: Sth }>(
    'uname.lookup',
    { username },
  );
  if (!r.cert || !r.proof || !r.sth) return { found: false };
  const v = await assertInLog(r.cert, r.proof, r.sth);
  if (!r.card) return { found: true, username: v.username, card: null, cardText: null };
  const card = await OnyxTor!.parseCard(r.card);
  if (card.root !== v.root) throw new Error('cartão não corresponde ao @username');
  return { found: true, username: v.username, card, cardText: r.card };
}

// Depois de restaurar a frase em outro aparelho, o certificado do @username não vem junto:
// quando o nó fica pronto, pedimos ao supernó o certificado já emitido para esta identidade.
let recoverTried = false;
if (OnyxTor && supernode) {
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status !== 'ready' || recoverTried) return;
    const me = OnyxTor!.identityStatus();
    if (!me.exists || me.username) return;
    recoverTried = true;
    recoverUsername()
      .then((u) => u && identityStore.refresh())
      .catch(() => {
        recoverTried = false; // supernó offline: tenta de novo na próxima vez que o nó subir
      });
  });
}

// ------------------------------------------------------------- busca em cascata

export type SearchResult =
  | { kind: 'contact'; contact: Contact }
  | {
      kind: 'found';
      username: string;
      card: VerifiedCard | null;
      cardText: string | null;
      source: 'cache' | 'supernode' | 'stale-cache';
      fetchedAt: number;
    }
  | { kind: 'not-found'; source: 'cache' | 'supernode' | 'stale-cache'; fetchedAt: number };

/**
 * Busca @username exato em cascata:
 *   1. contato salvo com esse @  → abre direto (offline)
 *   2. cache válido (24 h encontrado / 10 min não encontrado)
 *   3. supernó (resultado verificado é gravado no cache)
 *   4. se o supernó falhar: cache vencido, marcado como possivelmente desatualizado
 */
export async function searchUsername(username: string, opts: { force?: boolean } = {}): Promise<SearchResult> {
  await contactsStore.ensureLoaded();
  const contact = contactsStore.getSnapshot().find((c) => c.username === username && c.status !== 'blocked');
  if (contact && !opts.force) return { kind: 'contact', contact };

  const cached = await getCachedLookup(username).catch(() => null);
  if (cached?.fresh && !opts.force) return fromCache(cached, 'cache');

  try {
    const r = await lookupUsername(username);
    const now = Date.now();
    if (!r.found) {
      await putCachedLookup(username, false, null, null, now).catch(() => {});
      return { kind: 'not-found', source: 'supernode', fetchedAt: now };
    }
    await putCachedLookup(username, true, r.card?.root ?? null, r.cardText, now).catch(() => {});
    return { kind: 'found', username: r.username, card: r.card, cardText: r.cardText, source: 'supernode', fetchedAt: now };
  } catch (e) {
    // Alerta de segurança nunca cai para o cache: o problema é justamente confiar no cartório.
    if (cached && !(e instanceof Error && e.message.startsWith('ALERTA'))) return fromCache(cached, 'stale-cache');
    throw e;
  }
}

async function fromCache(c: CachedLookup, source: 'cache' | 'stale-cache'): Promise<SearchResult> {
  if (!c.found) return { kind: 'not-found', source, fetchedAt: c.fetchedAt };
  // O cartão em cache é reverificado (assinatura) pelo nativo — barato e evita confiar em dado adulterado.
  const card = c.card ? await OnyxTor!.parseCard(c.card).catch(() => null) : null;
  return { kind: 'found', username: c.username, card, cardText: card ? c.card : null, source, fetchedAt: c.fetchedAt };
}

// Higiene do cache de buscas (entradas vencidas há mais de 30 dias).
if (OnyxTor && supernode) setTimeout(() => pruneLookupCache().catch(() => {}), 10_000);
