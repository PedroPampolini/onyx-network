import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { publicKey } from './protocol/crypto.ts';

/**
 * Chave do Onion Service v3 gerada ANTES de o Tor rodar (para `npm run create-supernode` já saber o .onion).
 * Grava no HiddenServiceDir os mesmos arquivos que o Tor gravaria; ao subir, o Tor usa esta chave.
 *
 *  - hs_ed25519_secret_key: "== ed25519v1-secret: type0 ==\0\0\0" + chave expandida (64 bytes, RFC 8032 §5.1.5);
 *  - hs_ed25519_public_key: "== ed25519v1-public: type0 ==\0\0\0" + chave pública (32 bytes);
 *  - hostname: "<endereço>.onion\n".
 * O endereço segue a rend-spec-v3 §6: base32(pub || CHECKSUM[:2] || 0x03).
 */
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Endereço .onion v3 (sem o sufixo) de uma chave pública Ed25519. */
export function onionAddress(pub: Uint8Array): string {
  const version = Buffer.from([3]);
  const checksum = createHash('sha3-256').update(Buffer.concat([Buffer.from('.onion checksum'), pub, version])).digest().subarray(0, 2);
  return base32(Buffer.concat([pub, checksum, version]));
}

/** Chave expandida de 64 bytes que o Tor guarda: SHA-512(semente) com o escalar "clampado". */
export function expandedSecret(seed: Uint8Array): Buffer {
  const h = createHash('sha512').update(seed).digest();
  h[0] &= 248;
  h[31] &= 127;
  h[31] |= 64;
  return h;
}

/** Grava a chave no formato do Tor em `hsDir` e devolve o endereço (sem ".onion"). */
export function writeOnionKey(hsDir: string, seed: Uint8Array): string {
  const pub = publicKey(seed);
  const address = onionAddress(pub);
  mkdirSync(hsDir, { recursive: true, mode: 0o700 });
  const header = (kind: string) => Buffer.concat([Buffer.from(`== ed25519v1-${kind}: type0 ==`), Buffer.alloc(3)]);
  writeFileSync(join(hsDir, 'hs_ed25519_secret_key'), Buffer.concat([header('secret'), expandedSecret(seed)]), { mode: 0o600 });
  writeFileSync(join(hsDir, 'hs_ed25519_public_key'), Buffer.concat([header('public'), Buffer.from(pub)]), { mode: 0o600 });
  writeFileSync(join(hsDir, 'hostname'), `${address}.onion\n`, { mode: 0o600 });
  return address;
}
