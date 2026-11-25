import { ascii, b64, signEd25519, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { USERNAME_RE } from './username.ts';

/**
 * Certificado de @username emitido pelo cartório (chave raiz do supernó = chave do cartório).
 *
 * Transporte: "onyxu1:" + base64url(JSON {v, u, root, ts, idx, reg, sig}).
 * Bytes assinados: "onyx-uname-v1|<u>|<root>|<ts>|<idx>".
 * `idx` = posição no log de transparência; `reg` = chave pública do cartório (informativo —
 * o app confere contra a chave do cartório embutida nele).
 */
export type UsernameCert = { u: string; root: string; ts: number; idx: number; reg: string; sig: string };

export const CERT_PREFIX = 'onyxu1:';

export const certSignedBytes = (u: string, root: string, ts: number, idx: number): Buffer =>
  ascii(`onyx-uname-v1|${u}|${root}|${ts}|${idx}`);

export function issueCert(registrySeed: Uint8Array, registryPub: string, u: string, root: string, ts: number, idx: number): UsernameCert {
  const sig = b64(signEd25519(registrySeed, certSignedBytes(u, root, ts, idx)));
  return { u, root, ts, idx, reg: registryPub, sig };
}

export const encodeCert = (c: UsernameCert): string =>
  CERT_PREFIX + b64(Buffer.from(JSON.stringify({ v: 1, u: c.u, root: c.root, ts: c.ts, idx: c.idx, reg: c.reg, sig: c.sig }), 'utf8'));

/** Decodifica e verifica contra a chave do cartório esperada. Lança Error se inválido. */
export function decodeVerifiedCert(text: string, registryKey: string): UsernameCert {
  if (!text.startsWith(CERT_PREFIX)) throw new Error('não é um certificado de username');
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(unb64(text.slice(CERT_PREFIX.length)).toString('utf8'));
  } catch {
    throw new Error('certificado corrompido');
  }
  if (j.v !== 1) throw new Error('versão de certificado não suportada');
  const c: UsernameCert = {
    u: String(j.u), root: String(j.root), ts: Number(j.ts), idx: Number(j.idx), reg: String(j.reg), sig: String(j.sig),
  };
  if (!USERNAME_RE.test(c.u)) throw new Error('username inválido no certificado');
  if (c.reg !== registryKey) throw new Error('certificado de outro cartório');
  if (!verifyEd25519(unb64(registryKey), certSignedBytes(c.u, c.root, c.ts, c.idx), unb64(c.sig))) {
    throw new Error('assinatura do certificado inválida');
  }
  return c;
}
