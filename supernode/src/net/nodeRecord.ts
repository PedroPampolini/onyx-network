import { ascii, b64, publicKey, sha256, signEd25519, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { canon, onlyKeys } from './canon.ts';

/**
 * Registro de supernó (público): quem é (chave), onde está (endereço) e um nome legível.
 * Assinado com a chave do supernó. O ID no DHT é SHA-256(chave), então o supernó não escolhe a posição.
 */
export type NodeRecord = { v: 1; key: string; addr: string; name: string; ver: string; ts: number; sig: string };

export const NET_VER = 'onyx-net/1';
const ONION_RE = /^[a-z2-7]{56}$/;
const DIRECT_RE = /^127\.0\.0\.1:\d{1,5}$/;
const NAME_RE = /^[\p{L}\p{N} _.-]{1,32}$/u;

export class NetError extends Error {}

export const isOnionAddr = (a: string) => ONION_RE.test(a);
/** Endereço "direto" (sem Tor): só para testes automáticos e para o cluster em modo --direto. */
export const isDirectAddr = (a: string) => DIRECT_RE.test(a);

const signedBytes = (r: Omit<NodeRecord, 'sig'>) =>
  Buffer.from('onyx-node-v1|' + canon({ v: r.v, key: r.key, addr: r.addr, name: r.name, ver: r.ver, ts: r.ts }), 'utf8');

export function signNodeRecord(seed: Uint8Array, addr: string, name: string, ts: number): NodeRecord {
  const base = { v: 1 as const, key: b64(publicKey(seed)), addr, name: cleanNodeName(name), ver: NET_VER, ts };
  return { ...base, sig: b64(signEd25519(seed, signedBytes(base))) };
}

export const cleanNodeName = (n: string) => {
  const s = n.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 32);
  return s || 'supernó';
};

/** Valida formato e assinatura. Lança NetError. */
export function checkNodeRecord(raw: unknown, allowDirect: boolean): NodeRecord {
  if (!onlyKeys(raw, ['v', 'key', 'addr', 'name', 'ver', 'ts', 'sig'])) throw new NetError('registro de supernó inválido');
  const r = raw as NodeRecord;
  if (r.v !== 1 || typeof r.key !== 'string' || typeof r.addr !== 'string' || typeof r.name !== 'string') {
    throw new NetError('registro de supernó inválido');
  }
  if (typeof r.ver !== 'string' || !r.ver.startsWith('onyx-net/')) throw new NetError('versão de rede desconhecida');
  if (!isOnionAddr(r.addr) && !(allowDirect && isDirectAddr(r.addr))) throw new NetError('endereço de supernó inválido');
  if (!NAME_RE.test(r.name)) throw new NetError('nome de supernó inválido');
  if (!Number.isSafeInteger(r.ts) || r.ts <= 0) throw new NetError('data inválida');
  let ok = false;
  try {
    const key = unb64(r.key);
    ok = key.length === 32 && verifyEd25519(key, signedBytes(r), unb64(String(r.sig)));
  } catch {
    ok = false;
  }
  if (!ok) throw new NetError('assinatura do registro de supernó inválida');
  return { v: 1, key: r.key, addr: r.addr, name: r.name, ver: r.ver, ts: r.ts, sig: r.sig };
}

export const nodeId = (key: string): Buffer => sha256(unb64(key));

/** Bytes que o supernó assina para provar que controla a chave E responde naquele endereço. */
export const challengeBytes = (nonce: string, addr: string) => ascii(`onyx-node-chal-v1|${nonce}|${addr}`);

/** Rótulo curto para logs: "sn3 (abcd1234…)". */
export const label = (r: Pick<NodeRecord, 'name' | 'addr'>) => `${r.name} (${isDirectAddr(r.addr) ? r.addr : `${r.addr.slice(0, 8)}…`})`;
