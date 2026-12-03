import { issueCard, type IdentityCard } from '../src/protocol/card.ts';
import { publicKey, randomBytes } from '../src/protocol/crypto.ts';

export const onion = (c: string) => c.repeat(56);

export type TestIdentity = { rootSeed: Buffer; deviceSeed: Buffer; card: IdentityCard };

export function newIdentity(onionAddr: string, name = 'Teste'): TestIdentity {
  const rootSeed = randomBytes(32);
  const deviceSeed = randomBytes(32);
  return { rootSeed, deviceSeed, card: issueCard(rootSeed, publicKey(deviceSeed), onionAddr, name, Date.now()) };
}
