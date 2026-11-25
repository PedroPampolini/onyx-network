import { secureDb } from '../storage/secureDb';

/**
 * Cache das buscas por @username no supernó (banco cifrado).
 *
 * Só entram resultados JÁ VERIFICADOS (certificado do cartório + prova no log + cartão assinado).
 * - Encontrado: válido por 24 h. O vínculo @nome → identidade nunca muda (username é imutável);
 *   o que envelhece é o cartão (o .onion muda se a pessoa trocar de aparelho).
 * - Não encontrado: válido por 10 min (o nome pode ser registrado a qualquer momento).
 * - Vencido: ainda é usado se o supernó estiver offline, marcado como "pode estar desatualizado".
 */
export const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
export const NOT_FOUND_TTL_MS = 10 * 60 * 1000;

export type CachedLookup = {
  username: string;
  found: boolean;
  root: string | null;
  /** Cartão "onyx1:…" (pode faltar se a pessoa nunca publicou um no supernó). */
  card: string | null;
  fetchedAt: number;
  fresh: boolean;
};

type Row = { username: string; found: number; root: string | null; card: string | null; fetched_at: number };

export async function getCachedLookup(username: string, now = Date.now()): Promise<CachedLookup | null> {
  const r = await (await secureDb()).getFirstAsync<Row>('SELECT * FROM lookup_cache WHERE username = ?', username);
  if (!r) return null;
  const ttl = r.found ? FOUND_TTL_MS : NOT_FOUND_TTL_MS;
  return { username: r.username, found: !!r.found, root: r.root, card: r.card, fetchedAt: r.fetched_at, fresh: now - r.fetched_at < ttl };
}

export async function putCachedLookup(username: string, found: boolean, root: string | null, card: string | null, now = Date.now()) {
  await (await secureDb()).runAsync(
    `INSERT INTO lookup_cache (username, found, root, card, fetched_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(username) DO UPDATE SET found = excluded.found, root = excluded.root, card = excluded.card,
       fetched_at = excluded.fetched_at`,
    username, found ? 1 : 0, root, card, now,
  );
}

/** Remove entradas vencidas há mais de 30 dias (higiene). */
export async function pruneLookupCache(now = Date.now()) {
  await (await secureDb()).runAsync('DELETE FROM lookup_cache WHERE fetched_at < ?', now - 30 * 24 * 60 * 60 * 1000);
}
