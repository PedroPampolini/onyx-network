import { argon2id } from 'hash-wasm';

import { sha256 } from '../protocol/crypto.ts';

/**
 * Tag de 6 dígitos do nome de usuário (`pedro#123456`) — ADR 0021. Sem cartório: a tag nasce de uma prova de
 * trabalho presa à chave raiz E ao nome de usuário. Ninguém a escolhe, e chegar a um `nome#tag` específico de outra
 * pessoa custa ~1 milhão de provas — inclusive trocando de nome (v2: na v1 a tag era só da chave, e quem tinha a
 * mesma tag por acaso virava "qualquer-nome#tag" de graça só renomeando).
 *
 *   h = Argon2id(senha = "onyx-tag-v2|<raiz>|<nome>|<nonce>", sal = SHA-256("onyx-tag-v2")[0..16],
 *                memória 19 MiB, 2 iterações, paralelismo 1, 32 bytes)
 *   válida se h começa com DIFFICULTY bits zero;   tag = (uint32 big-endian de h[4..8]) mod 1 000 000
 *
 * Uma prova por nome de usuário (trocar de nome = prova nova = tag nova); conferir custa um Argon2id (~50 ms no PC).
 * Os parâmetros fazem parte do protocolo: mudar = "onyx-tag-v3".
 */
export const TAG_PARAMS = { memoryKiB: 19456, iterations: 2, parallelism: 1, hashLength: 32, difficulty: 6 } as const;
export const TAG_SALT = sha256(Buffer.from('onyx-tag-v2', 'utf8')).subarray(0, 16);
export const NONCE_RE = /^[A-Za-z0-9_-]{1,24}$/;
export const TAG_RE = /^\d{6}$/;

export async function tagHash(author: string, name: string, nonce: string): Promise<Buffer> {
  const h = await argon2id({
    password: Buffer.from(`onyx-tag-v2|${author}|${name}|${nonce}`, 'utf8'),
    salt: TAG_SALT,
    parallelism: TAG_PARAMS.parallelism,
    iterations: TAG_PARAMS.iterations,
    memorySize: TAG_PARAMS.memoryKiB,
    hashLength: TAG_PARAMS.hashLength,
    outputType: 'binary',
  });
  return Buffer.from(h);
}

export function leadingZeroBits(h: Uint8Array): number {
  let n = 0;
  for (const b of h) {
    if (b === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(b) - 24;
  }
  return n;
}

export const tagOf = (h: Uint8Array): string => (Buffer.from(h).readUInt32BE(4) % 1_000_000).toString().padStart(6, '0');

/** null = o nonce não vale (não tem os bits zero exigidos). */
export async function tagFor(author: string, name: string, nonce: string): Promise<string | null> {
  if (!NONCE_RE.test(nonce) || !isValidName(name)) return null;
  const h = await tagHash(author, name, nonce);
  return leadingZeroBits(h) >= TAG_PARAMS.difficulty ? tagOf(h) : null;
}

export class TagError extends Error {}

/**
 * Conferência com cache (raiz|nome|nonce → tag) e limite de conferências NOVAS por minuto: cada uma custa ~50 ms de
 * CPU, e quem manda perfis falsos em massa não pode travar o supernó.
 */
export class TagVerifier {
  private cache = new Map<string, string | null>();
  private recent: number[] = [];
  constructor(
    private readonly perMinute = 120,
    private readonly now: () => number = Date.now,
  ) {}

  async check(author: string, name: string, nonce: string, tag: string): Promise<boolean> {
    if (!TAG_RE.test(tag) || !NONCE_RE.test(nonce) || !isValidName(name)) return false;
    const k = `${author}|${name}|${nonce}`;
    if (!this.cache.has(k)) {
      const t = this.now();
      this.recent = this.recent.filter((x) => t - x < 60_000);
      if (this.recent.length >= this.perMinute) throw new TagError('muitas conferências de tag agora; tente em instantes');
      this.recent.push(t);
      this.cache.set(k, await tagFor(author, name, nonce));
      if (this.cache.size > 20_000) this.cache.delete(this.cache.keys().next().value!);
    }
    return this.cache.get(k) === tag;
  }
}

/** Procura um nonce válido (usado pelos autores de teste do admin; o app faz o mesmo em Kotlin). */
export async function mineTag(author: string, name: string, start = 0): Promise<{ nonce: string; tag: string; tries: number }> {
  if (!isValidName(name)) throw new TagError('nome de usuário inválido');
  for (let i = start; ; i++) {
    const nonce = i.toString(36);
    const tag = await tagFor(author, name, nonce);
    if (tag) return { nonce, tag, tries: i - start + 1 };
  }
}

/**
 * Nome (a parte antes do #): minúsculas, sem acentos, 3–20 de [a-z0-9_.], sem começar/terminar com ponto nem "..".
 * normalizeName NÃO remove caracteres inválidos (o usuário vê o erro); só tira acentos e caixa.
 */
export const normalizeName = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const NAME_RE = /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9_.]{3,20}$/;
export const isValidName = (s: string) => NAME_RE.test(s);
