import Storage from 'expo-sqlite/kv-store';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { OnyxTor, type PublicProfile } from '../../../modules/onyx-tor';
import { followsStore } from '../follows/follows';
import { nodeStore } from '../node/nodeStore';

/**
 * Perfil público e nome#tag (Fase 5a, ADR 0021). Tudo vai para a rede de supernós como registro
 * assinado pela raiz; a tag nasce de uma prova de trabalho feita UMA vez por conta.
 *
 *  - Meu perfil: o nativo guarda o último publicado (mostra offline) e a tag.
 *  - Republica ao ficar "pronto" (mantém as réplicas e atualiza o cartão).
 *  - Perfis e fotos de outras pessoas: cache em memória + disco (foto é endereçada pelo hash, nunca muda).
 */

export type Hit = { name: string; tag: string; author: string; ts: number };
export type OtherProfile = PublicProfile & { author: string; nodes: string[] };

/** Mesma regra do supernó e do Kotlin. */
export const normalizeName = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const NAME_RE = /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9_.]{3,20}$/;
export const nameProblem = (n: string): string | null => {
  if (n.length < 3) return 'pelo menos 3 caracteres';
  if (n.length > 20) return 'no máximo 20 caracteres';
  if (!/^[a-z0-9_.]+$/.test(n)) return 'só letras, números, "_" e "."';
  if (n.startsWith('.') || n.endsWith('.') || n.includes('..')) return 'o ponto não pode ficar no começo, no fim nem repetido';
  return null;
};

const hasNet = () => typeof OnyxTor?.myProfile === 'function';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------ meu perfil

type Mine = { profile: PublicProfile | null; tag: string | null };
let mine: Mine = read();
const listeners = new Set<() => void>();

function read(): Mine {
  if (!hasNet()) return { profile: null, tag: null };
  try {
    const profile = OnyxTor!.myProfile();
    return { profile, tag: profile?.tag ?? null };
  } catch {
    return { profile: null, tag: null };
  }
}

/** Tag já gerada para este nome de usuário (a tag é da chave E do nome — tag v2). */
export function tagForName(name: string): string | null {
  if (!hasNet() || !NAME_RE.test(name)) return null;
  try {
    return OnyxTor!.myTag(name)?.tag ?? null;
  } catch {
    return null;
  }
}
function refresh() {
  mine = read();
  listeners.forEach((l) => l());
}

export function useMyProfile(): Mine {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => mine,
  );
}

/** Prova de trabalho da tag do nome de usuário. onProgress(tentativas) — em média ~64 (é sorteio). */
export async function mineTag(name: string, onProgress: (tries: number) => void): Promise<{ tag: string; ms: number }> {
  if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem a rede de supernós.');
  const sub = OnyxTor.addListener('onTagProgress', (e) => onProgress(e.tries));
  try {
    const r = await OnyxTor.mineTag(name);
    refresh();
    return { tag: r.tag, ms: r.ms };
  } finally {
    sub.remove();
  }
}

export const cancelMineTag = () => OnyxTor?.cancelMineTag?.();

export type ProfileInput = { name: string; display: string; bio: string; photo: string; photoData?: string | null; photoMime?: string | null };

export async function publishProfile(p: ProfileInput) {
  if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem a rede de supernós.');
  const r = await OnyxTor.publishProfile(p.name, p.display, p.bio, p.photo, p.photoData ?? null, p.photoMime ?? null);
  if (p.photoData && p.photoMime) putPhoto(r.photo, p.photoMime, p.photoData);
  refresh();
  nodeStore.log(`perfil publicado: ${r.name}#${r.tag} em ${r.nodes.join(', ')}${r.failed.length ? ` (falhou em ${r.failed.join(', ')})` : ''}`);
  return r;
}

// Republica ao ficar pronto (uma vez por execução): mantém as réplicas e o cartão (endereço) atualizados.
let republished = false;
if (OnyxTor && hasNet()) {
  OnyxTor.addListener('onStatus', (st) => {
    if (st.status !== 'ready' || republished) return;
    const p = read().profile;
    if (!p) return;
    republished = true;
    setTimeout(() => {
      publishProfile({ name: p.name, display: p.display, bio: p.bio, photo: p.photo }).catch((e) => {
        republished = false;
        nodeStore.log(`perfil: não deu para republicar agora (${errText(e)})`);
      });
    }, 5_000);
  });
}

// ------------------------------------------------------------------ outras pessoas

const PROFILE_TTL_MS = 5 * 60 * 1000;
const profiles = new Map<string, { p: OtherProfile | null; at: number }>();

export async function fetchProfile(author: string, force = false): Promise<OtherProfile | null> {
  const c = profiles.get(author);
  if (c && !force && Date.now() - c.at < PROFILE_TTL_MS) return c.p;
  if (!OnyxTor || !hasNet()) return c?.p ?? diskProfile(author);
  try {
    const p = await OnyxTor.getProfile(author);
    profiles.set(author, { p, at: Date.now() });
    if (p) {
      Storage.setItemSync(`onyx.profile.${author}`, JSON.stringify(p));
      followsStore.refreshSnapshot(author, p).catch(() => {});
    }
    return p;
  } catch (e) {
    const old = c?.p ?? diskProfile(author);
    if (old) return old; // offline: mostra o último conhecido
    throw e;
  }
}

function diskProfile(author: string): OtherProfile | null {
  try {
    const t = Storage.getItemSync(`onyx.profile.${author}`);
    return t ? (JSON.parse(t) as OtherProfile) : null;
  } catch {
    return null;
  }
}

export async function searchNames(input: string): Promise<Hit[]> {
  if (!OnyxTor || !hasNet()) throw new Error('Este APK ainda não tem a rede de supernós.');
  return OnyxTor.searchName(normalizeName(input));
}

export async function fetchCard(author: string): Promise<string | null> {
  if (!OnyxTor || !hasNet()) return null;
  return OnyxTor.getCard(author);
}

// ------------------------------------------------------------------ fotos (endereçadas pelo hash: nunca mudam)

const photos = new Map<string, string>();

function putPhoto(hash: string, mime: string, data: string) {
  // base64url (rede) → base64 padrão com padding (data URI).
  const std = data.replace(/-/g, '+').replace(/_/g, '/');
  const uri = `data:${mime};base64,${std}${'='.repeat((4 - (std.length % 4)) % 4)}`;
  photos.set(hash, uri);
  try {
    Storage.setItemSync(`onyx.photo.${hash}`, uri);
  } catch {
    /* cache em disco é só conveniência */
  }
  return uri;
}

export async function fetchPhoto(hash: string): Promise<string | null> {
  if (!hash) return null;
  const mem = photos.get(hash);
  if (mem) return mem;
  try {
    const disk = Storage.getItemSync(`onyx.photo.${hash}`);
    if (disk) {
      photos.set(hash, disk);
      return disk;
    }
  } catch {
    /* segue para a rede */
  }
  if (!OnyxTor || !hasNet()) return null;
  const b = await OnyxTor.getBlob(hash);
  return b ? putPhoto(hash, b.mime, b.data) : null;
}

/** Foto como data URI (null enquanto carrega ou se não houver). */
export function usePhoto(hash: string | null | undefined): string | null {
  const [uri, setUri] = useState<string | null>(hash ? (photos.get(hash) ?? null) : null);
  useEffect(() => {
    let alive = true;
    if (!hash) {
      setUri(null);
      return;
    }
    fetchPhoto(hash)
      .then((u) => alive && setUri(u))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [hash]);
  return uri;
}
