import { createHash, createPrivateKey, createPublicKey, randomBytes as nodeRandom, sign, verify } from 'node:crypto';

/**
 * Primitivas idênticas às do app (app/modules/onyx-tor/.../identity/Crypto.kt):
 * Ed25519 (RFC 8032) com chaves de 32 bytes, SHA-256 e base64url sem padding.
 */

export const b64 = (data: Uint8Array): string => Buffer.from(data).toString('base64url');

export function unb64(text: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('base64url inválido');
  return Buffer.from(text, 'base64url');
}

export const randomBytes = (n: number): Buffer => nodeRandom(n);

export const sha256 = (...parts: Uint8Array[]): Buffer => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};

// Envelopes DER mínimos para importar chaves Ed25519 "cruas" de 32 bytes.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function privateKeyObject(seed: Uint8Array) {
  if (seed.length !== 32) throw new Error('chave privada Ed25519 precisa de 32 bytes');
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

export function publicKey(seed: Uint8Array): Buffer {
  const der = createPublicKey(privateKeyObject(seed)).export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32);
}

export const signEd25519 = (seed: Uint8Array, message: Uint8Array): Buffer => sign(null, message, privateKeyObject(seed));

export function verifyEd25519(pub: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (pub.length !== 32 || signature.length !== 64) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, pub]), format: 'der', type: 'spki' });
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}

export const ascii = (s: string): Buffer => Buffer.from(s, 'ascii');
