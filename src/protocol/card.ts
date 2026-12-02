import { ascii, b64, publicKey, signEd25519, unb64, verifyEd25519 } from './crypto.ts';

/**
 * Cartão de identidade — formato idêntico a app/.../identity/IdentityCard.kt.
 *
 * Transporte: "onyx1:" + base64url(JSON {v, root, device, onion, name, ts, sig[, uc]}).
 * Bytes assinados pela RAIZ: "onyx-card-v1|root|device|onion|b64(nameUtf8)|ts".
 * `uc` (opcional) = certificado do antigo cartório (Fase 3, removido no ADR 0021): aceito e ignorado.
 */
export type IdentityCard = {
  root: string;
  device: string;
  onion: string;
  name: string;
  issuedAt: number;
  sig: string;
  /** Certificado de @username ("onyxu1:…"), fora da assinatura do cartão. */
  uc?: string;
};

export const CARD_PREFIX = 'onyx1:';
const MAX_NAME = 40;
const ONION_RE = /^[a-z2-7]{56}$/;

// Mesmo comportamento do Kotlin: \p{Cntrl} (ASCII) vira espaço, trim, até 40 unidades UTF-16.
export const cleanName = (name: string): string => name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAX_NAME);

export const cardSignedBytes = (root: string, device: string, onion: string, name: string, ts: number): Buffer =>
  ascii(`onyx-card-v1|${root}|${device}|${onion}|${b64(Buffer.from(name, 'utf8'))}|${ts}`);

export function issueCard(rootSeed: Uint8Array, devicePub: Uint8Array, onion: string, name: string, ts: number, uc?: string): IdentityCard {
  const root = b64(publicKey(rootSeed));
  const device = b64(devicePub);
  const clean = cleanName(name);
  const sig = b64(signEd25519(rootSeed, cardSignedBytes(root, device, onion, clean, ts)));
  return { root, device, onion, name: clean, issuedAt: ts, sig, ...(uc ? { uc } : {}) };
}

export function encodeCard(c: IdentityCard): string {
  const json: Record<string, unknown> = { v: 1, root: c.root, device: c.device, onion: c.onion, name: c.name, ts: c.issuedAt, sig: c.sig };
  if (c.uc) json.uc = c.uc;
  return CARD_PREFIX + b64(Buffer.from(JSON.stringify(json), 'utf8'));
}

/** Decodifica E verifica a assinatura da raiz. Lança Error com motivo legível. */
export function decodeVerifiedCard(text: string): IdentityCard {
  const t = text.trim();
  if (!t.startsWith(CARD_PREFIX)) throw new Error('não é um cartão Onyx');
  if (t.length >= 4096) throw new Error('cartão grande demais');
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(unb64(t.slice(CARD_PREFIX.length)).toString('utf8'));
  } catch {
    throw new Error('cartão corrompido');
  }
  if (j.v !== 1) throw new Error('versão de cartão não suportada');
  const card: IdentityCard = {
    root: String(j.root),
    device: String(j.device),
    onion: String(j.onion),
    name: typeof j.name === 'string' ? j.name : '',
    issuedAt: Number(j.ts),
    sig: String(j.sig),
    ...(typeof j.uc === 'string' ? { uc: j.uc } : {}),
  };
  if (!ONION_RE.test(card.onion)) throw new Error('endereço onion inválido no cartão');
  if (card.name !== cleanName(card.name)) throw new Error('nome inválido no cartão');
  if (!Number.isSafeInteger(card.issuedAt)) throw new Error('data inválida no cartão');
  let ok = false;
  try {
    ok = verifyEd25519(unb64(card.root), cardSignedBytes(card.root, card.device, card.onion, card.name, card.issuedAt), unb64(card.sig));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error('assinatura do cartão inválida');
  return card;
}
