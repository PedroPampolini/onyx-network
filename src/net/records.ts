import { b64, publicKey, sha256, signEd25519, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { canon, CanonError, onlyKeys } from './canon.ts';

/**
 * Registros guardados no DHT (ADR 0020). Todo registro é PÚBLICO e assinado pelo autor (raiz),
 * ou CIFRADO pelo aparelho (backup). O supernó nunca guarda nada que ele consiga ler e que seja sigiloso.
 *
 *   { v:1, type, author:<raiz b64url>, ts, body:{...}, sig }
 *   sig = Ed25519(raiz, "onyx-rec-v1|" + canon({v,type,author,ts,body}))
 *
 * Tipos desta etapa:
 *   head   cabeça do log do autor        {seq, hash}                      chave "log:"+autor, substitui se seq maior
 *   entry  entrada do log                {seq, prev, kind, text|target}   chave "log:"+autor, uma por seq, imutável
 *   backup backup de contatos cifrado    {blob}                           chave "backup:"+autor, substitui se ts maior
 */
export type Rec = { v: 1; type: RecType; author: string; ts: number; body: Record<string, unknown>; sig: string };
export type RecType = 'head' | 'entry' | 'backup';
export const REC_TYPES: RecType[] = ['head', 'entry', 'backup'];

export const MAX_POST_CHARS = 2000;
export const MAX_ENTRY_BYTES = 4096;
export const MAX_BACKUP_CHARS = 384 * 1024;
const FUTURE_SKEW_MS = 24 * 3600 * 1000;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const BLOB_RE = /^obk1\.[A-Za-z0-9_-]+$/;

export class RecError extends Error {}

/** O que o armazenamento precisa saber de um registro já validado. */
export type RecInfo = {
  rec: Rec;
  text: string; // JSON canônico completo (com sig)
  /** Rótulo da chave no DHT ("log:<autor>") e a chave em si (SHA-256 do rótulo). */
  label: string;
  dkey: Buffer;
  /** Posição dentro da chave: '' para tipos de um registro só; seq para entradas. */
  slot: string;
  /** Versão para substituir (seq do head, ts do backup); 0 para imutáveis. */
  ver: number;
  hash: string;
  bytes: number;
  /** Entrada de apagamento: hash da entrada apagada. */
  target: string | null;
};

const signedBytes = (r: Omit<Rec, 'sig'>) =>
  Buffer.from('onyx-rec-v1|' + canon({ v: r.v, type: r.type, author: r.author, ts: r.ts, body: r.body }), 'utf8');

export const dhtKey = (label: string): Buffer => sha256(Buffer.from(label, 'utf8'));
export const recHash = (r: Rec): string => b64(sha256(Buffer.from(canon(r), 'utf8')));
export const logLabel = (author: string) => `log:${author}`;

export function signRec(seed: Uint8Array, type: RecType, ts: number, body: Record<string, unknown>): Rec {
  const base = { v: 1 as const, type, author: b64(publicKey(seed)), ts, body };
  return { ...base, sig: b64(signEd25519(seed, signedBytes(base))) };
}

const isInt = (n: unknown, min: number): n is number => Number.isSafeInteger(n) && (n as number) >= min;

/** Valida formato, tamanho e assinatura. Lança RecError com motivo legível. */
export function checkRec(raw: unknown, now = Date.now()): RecInfo {
  if (!onlyKeys(raw, ['v', 'type', 'author', 'ts', 'body', 'sig'])) throw new RecError('registro inválido');
  const r = raw as Rec;
  if (r.v !== 1 || !REC_TYPES.includes(r.type)) throw new RecError('tipo de registro desconhecido');
  if (typeof r.author !== 'string' || !HASH_RE.test(r.author)) throw new RecError('autor inválido');
  if (!isInt(r.ts, 1)) throw new RecError('data inválida');
  if (r.ts > now + FUTURE_SKEW_MS) throw new RecError('data no futuro');
  if (!r.body || typeof r.body !== 'object' || Array.isArray(r.body)) throw new RecError('corpo inválido');

  let text: string;
  try {
    text = canon(r);
  } catch (e) {
    throw new RecError(e instanceof CanonError ? `registro não canônico: ${e.message}` : 'registro inválido');
  }
  const b = r.body;
  let label: string;
  let slot = '';
  let ver = 0;
  let target: string | null = null;
  switch (r.type) {
    case 'head':
      if (!onlyKeys(b, ['seq', 'hash']) || !isInt(b.seq, 0) || typeof b.hash !== 'string') throw new RecError('cabeça inválida');
      if (b.seq === 0 ? b.hash !== '' : !HASH_RE.test(b.hash)) throw new RecError('cabeça inválida');
      label = logLabel(r.author);
      ver = b.seq;
      break;
    case 'entry': {
      if (!onlyKeys(b, ['seq', 'prev', 'kind', 'text', 'target']) || !isInt(b.seq, 1) || typeof b.prev !== 'string') {
        throw new RecError('entrada inválida');
      }
      if (b.seq === 1 ? b.prev !== '' : !HASH_RE.test(b.prev)) throw new RecError('entrada inválida (prev)');
      if (b.kind === 'post') {
        if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > MAX_POST_CHARS || 'target' in b) {
          throw new RecError('post inválido');
        }
      } else if (b.kind === 'delete') {
        if (typeof b.target !== 'string' || !HASH_RE.test(b.target) || 'text' in b) throw new RecError('apagamento inválido');
        target = b.target;
      } else {
        throw new RecError('tipo de entrada desconhecido');
      }
      if (Buffer.byteLength(text) > MAX_ENTRY_BYTES) throw new RecError('entrada grande demais');
      label = logLabel(r.author);
      slot = String(b.seq).padStart(10, '0');
      break;
    }
    case 'backup':
      if (!onlyKeys(b, ['blob']) || typeof b.blob !== 'string' || !BLOB_RE.test(b.blob)) throw new RecError('backup inválido');
      if (b.blob.length > MAX_BACKUP_CHARS) throw new RecError('backup grande demais');
      label = `backup:${r.author}`;
      ver = r.ts;
      break;
  }

  let ok = false;
  try {
    ok = verifyEd25519(unb64(r.author), signedBytes(r), unb64(String(r.sig)));
  } catch {
    ok = false;
  }
  if (!ok) throw new RecError('assinatura inválida');
  return { rec: r, text, label, dkey: dhtKey(label), slot, ver, hash: recHash(r), bytes: Buffer.byteLength(text), target };
}
