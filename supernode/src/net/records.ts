import { b64, publicKey, sha256, signEd25519, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { canon, CanonError, onlyKeys } from './canon.ts';
import { isValidName, NONCE_RE, TAG_RE } from './tag.ts';
import { decodeVerifiedCard } from '../protocol/card.ts';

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
 *   profile perfil público               {name, display, bio, photo, tag, nonce}  chave "profile:"+autor, ts maior
 *   name   entrada no índice de nomes    {name, tag, nonce, active}       chave "name:"+nome, uma por autor, ts maior
 *   blob   imagem (endereçada pelo hash) {mime, data}                     chave "blob:"+hash(bytes), imutável
 *   card   cartão de contato ("onyx1:…") {card}                           chave "card:"+autor, substitui se ts maior
 *          (para o "Conversar" a partir de um perfil: .onion e chave do aparelho, como o QR)
 *   ref    interação com um post         {to, toAuthor, kind, seq, hash, text?, active}  chave "refs:"+to,
 *          uma por (autor, seq), ts maior substitui (active:false = desfeita). Assinada por QUEM interagiu.
 * profile e name levam a prova da tag (Argon2id, ver tag.ts), conferida pelo supernó antes de gravar.
 *
 * Entradas do log (5c/5d): post {text} · delete {target} · reply {text, to, to_author} · like {to, to_author}.
 * A resposta/curtida mora no log de QUEM respondeu/curtiu; o "ref" no índice do post é só o atalho para achá-las.
 */
export type Rec = { v: 1; type: RecType; author: string; ts: number; body: Record<string, unknown>; sig: string };
export type RecType = 'head' | 'entry' | 'backup' | 'profile' | 'name' | 'blob' | 'card' | 'ref';
export const REC_TYPES: RecType[] = ['head', 'entry', 'backup', 'profile', 'name', 'blob', 'card', 'ref'];

export const MAX_POST_CHARS = 2000;
export const MAX_ENTRY_BYTES = 4096;
export const MAX_BACKUP_CHARS = 384 * 1024;
export const MAX_DISPLAY_CHARS = 40;
export const MAX_BIO_CHARS = 300;
/** Foto de perfil: ~100 KB de imagem → ~137 mil caracteres em base64url. */
export const MAX_BLOB_B64_CHARS = 140_000;
export const BLOB_MIMES = ['image/jpeg', 'image/webp', 'image/png'];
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
  /** profile/name: prova da tag, conferida (assíncrona, cara) antes de gravar. */
  tagProof: { name: string; nonce: string; tag: string } | null;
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
  let tagProof: RecInfo['tagProof'] = null;
  switch (r.type) {
    case 'head':
      if (!onlyKeys(b, ['seq', 'hash']) || !isInt(b.seq, 0) || typeof b.hash !== 'string') throw new RecError('cabeça inválida');
      if (b.seq === 0 ? b.hash !== '' : !HASH_RE.test(b.hash)) throw new RecError('cabeça inválida');
      label = logLabel(r.author);
      ver = b.seq;
      break;
    case 'entry': {
      if (!onlyKeys(b, ['seq', 'prev', 'kind', 'text', 'target', 'to', 'to_author']) || !isInt(b.seq, 1) || typeof b.prev !== 'string') {
        throw new RecError('entrada inválida');
      }
      if (b.seq === 1 ? b.prev !== '' : !HASH_RE.test(b.prev)) throw new RecError('entrada inválida (prev)');
      const textOk = typeof b.text === 'string' && !!b.text.trim() && b.text.length <= MAX_POST_CHARS;
      const toOk = typeof b.to === 'string' && HASH_RE.test(b.to) && typeof b.to_author === 'string' && HASH_RE.test(b.to_author);
      if (b.kind === 'post') {
        if (!textOk || 'target' in b || 'to' in b || 'to_author' in b) throw new RecError('post inválido');
      } else if (b.kind === 'delete') {
        if (typeof b.target !== 'string' || !HASH_RE.test(b.target) || 'text' in b || 'to' in b || 'to_author' in b) {
          throw new RecError('apagamento inválido');
        }
        target = b.target;
      } else if (b.kind === 'reply') {
        if (!textOk || !toOk || 'target' in b) throw new RecError('resposta inválida');
      } else if (b.kind === 'like') {
        if (!toOk || 'text' in b || 'target' in b) throw new RecError('curtida inválida');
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
    case 'profile': {
      if (!onlyKeys(b, ['name', 'display', 'bio', 'photo', 'tag', 'nonce'])) throw new RecError('perfil inválido');
      const { name, display, bio, photo } = b as Record<string, unknown>;
      if (typeof name !== 'string' || !isValidName(name)) throw new RecError('nome inválido');
      if (typeof display !== 'string' || display.length > MAX_DISPLAY_CHARS || /[\x00-\x1f\x7f]/.test(display) || display !== display.trim()) {
        throw new RecError('nome de exibição inválido');
      }
      if (typeof bio !== 'string' || bio.length > MAX_BIO_CHARS || /[\x00-\x09\x0b-\x1f\x7f]/.test(bio)) throw new RecError('bio inválida');
      if (typeof photo !== 'string' || (photo !== '' && !HASH_RE.test(photo))) throw new RecError('foto inválida');
      tagProof = proof(b);
      label = `profile:${r.author}`;
      ver = r.ts;
      break;
    }
    case 'name':
      if (!onlyKeys(b, ['name', 'tag', 'nonce', 'active']) || typeof b.name !== 'string' || !isValidName(b.name) || typeof b.active !== 'boolean') {
        throw new RecError('entrada de nome inválida');
      }
      tagProof = proof(b);
      label = `name:${b.name}`;
      slot = r.author;
      ver = r.ts;
      break;
    case 'card': {
      if (!onlyKeys(b, ['card']) || typeof b.card !== 'string') throw new RecError('cartão inválido');
      let card;
      try {
        card = decodeVerifiedCard(b.card);
      } catch (e) {
        throw new RecError(`cartão inválido: ${(e as Error).message}`);
      }
      if (card.root !== r.author) throw new RecError('cartão de outra pessoa');
      label = `card:${r.author}`;
      ver = card.issuedAt;
      break;
    }
    case 'ref': {
      if (!onlyKeys(b, ['to', 'to_author', 'kind', 'seq', 'hash', 'text', 'active'])) throw new RecError('interação inválida');
      if (typeof b.to !== 'string' || !HASH_RE.test(b.to) || typeof b.to_author !== 'string' || !HASH_RE.test(b.to_author)) {
        throw new RecError('interação inválida (alvo)');
      }
      if (!isInt(b.seq, 1) || typeof b.hash !== 'string' || !HASH_RE.test(b.hash) || typeof b.active !== 'boolean') {
        throw new RecError('interação inválida');
      }
      if (b.kind === 'reply') {
        if (b.active && (typeof b.text !== 'string' || !b.text.trim() || b.text.length > MAX_POST_CHARS)) throw new RecError('resposta inválida');
      } else if (b.kind !== 'like' || 'text' in b) {
        throw new RecError('interação inválida (tipo)');
      }
      if (Buffer.byteLength(text) > MAX_ENTRY_BYTES + 512) throw new RecError('interação grande demais');
      label = `refs:${b.to}`;
      slot = `${r.author}:${String(b.seq).padStart(10, '0')}`;
      ver = r.ts;
      break;
    }
    case 'blob': {
      if (!onlyKeys(b, ['mime', 'data']) || typeof b.mime !== 'string' || !BLOB_MIMES.includes(b.mime) || typeof b.data !== 'string') {
        throw new RecError('imagem inválida');
      }
      if (!/^[A-Za-z0-9_-]+$/.test(b.data) || b.data.length > MAX_BLOB_B64_CHARS) throw new RecError('imagem grande demais ou corrompida');
      const h = blobHash(b.data);
      label = `blob:${h}`;
      slot = h;
      break;
    }
  }

  let ok = false;
  try {
    ok = verifyEd25519(unb64(r.author), signedBytes(r), unb64(String(r.sig)));
  } catch {
    ok = false;
  }
  if (!ok) throw new RecError('assinatura inválida');
  return { rec: r, text, label, dkey: dhtKey(label), slot, ver, hash: recHash(r), bytes: Buffer.byteLength(text), target, tagProof };
}

function proof(b: Record<string, unknown>): { name: string; nonce: string; tag: string } {
  if (typeof b.tag !== 'string' || !TAG_RE.test(b.tag) || typeof b.nonce !== 'string' || !NONCE_RE.test(b.nonce)) {
    throw new RecError('prova da tag inválida');
  }
  return { name: String(b.name), nonce: b.nonce, tag: b.tag };
}

/** Endereço de uma imagem: SHA-256 dos BYTES (não do base64), em base64url. */
export const blobHash = (dataB64: string): string => b64(sha256(Buffer.from(dataB64, 'base64url')));
