import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { b64, publicKey, randomBytes, unb64 } from './protocol/crypto.ts';

/**
 * Chaves do supernó (geradas na 1ª execução, em DATA_DIR/identity.json):
 *  - root: identidade do supernó na rede (registro de supernó, desafios) e no handshake com os apps.
 *    O app fixa essa chave pública (app.json → extra.supernode.registryKey).
 *  - device: prova a identidade no handshake (como nos celulares).
 *
 * Desenvolvimento: arquivo em texto claro com permissão restrita. Produção: secret do Docker/KMS.
 * PERDER root = o supernó vira outro (outro ID na rede; o app.json que aponta para ele precisa mudar).
 */
export type NodeKeys = { rootSeed: Buffer; deviceSeed: Buffer; root: string; device: string };

export function loadOrCreateKeys(dataDir: string): NodeKeys {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'identity.json');
  if (!existsSync(file)) {
    writeFileSync(file, JSON.stringify({ v: 1, root: b64(randomBytes(32)), device: b64(randomBytes(32)) }, null, 2), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* Windows: sem chmod efetivo */
    }
  }
  const j = JSON.parse(readFileSync(file, 'utf8')) as { root: string; device: string };
  const rootSeed = unb64(j.root);
  const deviceSeed = unb64(j.device);
  return { rootSeed, deviceSeed, root: b64(publicKey(rootSeed)), device: b64(publicKey(deviceSeed)) };
}
