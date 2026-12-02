import Constants from 'expo-constants';
import { useSyncExternalStore } from 'react';

import { OnyxTor } from '../../../modules/onyx-tor';

/**
 * Cliente do supernó "de sempre" (ADR 0004/0014): mailbox, backup (transição) e cartão mais recente.
 * Perfil, nome#tag e busca já são da rede de supernós (ADR 0020/0021) — ver features/profile.
 * O supernó é OPCIONAL: tudo aqui pode falhar com "supernó offline" e a UI segue funcionando.
 *
 * Configuração em app.json → expo.extra.supernode = { onion, registryKey, seeds? }.
 * `registryKey` = chave pública da identidade do supernó (nome histórico: era a chave do cartório da Fase 3).
 */
type SupernodeConfig = { onion: string; registryKey: string };

const raw = (Constants.expoConfig?.extra as { supernode?: Partial<SupernodeConfig> } | undefined)?.supernode;
export const supernode: SupernodeConfig | null =
  raw?.onion && raw?.registryKey && /^[a-z2-7]{56}$/.test(raw.onion) ? { onion: raw.onion, registryKey: raw.registryKey } : null;

// O nativo precisa do .onion e da chave do supernó (mailbox para mensagens a quem está offline — ADR 0016).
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
