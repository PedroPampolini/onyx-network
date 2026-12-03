import type { IdentityCard } from './card.ts';
import { ascii, unb64, verifyEd25519 } from './crypto.ts';

/**
 * Autenticação mútua — idêntica a app/.../identity/Handshake.kt (ver ADR 0011).
 *   I -> R  hello   {card_I, nonce_I}
 *   R -> I  welcome {card_R, nonce_R, sig_R(resp)}
 *   I -> R  auth    {sig_I(init)}
 */
export const NONCE_BYTES = 32;

const transcript = (role: string, nI: string, nR: string, onionR: string, onionI: string) =>
  ascii(`onyx-hs-v1|${role}|${nI}|${nR}|${onionR}|${onionI}`);

export const respTranscript = (nI: string, nR: string, onionR: string, onionI: string) => transcript('resp', nI, nR, onionR, onionI);
export const initTranscript = (nI: string, nR: string, onionR: string, onionI: string) => transcript('init', nI, nR, onionR, onionI);

export function verifyDeviceSig(card: IdentityCard, message: Uint8Array, sigB64: string): boolean {
  try {
    return verifyEd25519(unb64(card.device), message, unb64(sigB64));
  } catch {
    return false;
  }
}
