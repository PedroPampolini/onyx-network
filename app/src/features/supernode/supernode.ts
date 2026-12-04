import Constants from 'expo-constants';

import { OnyxTor } from '../../../modules/onyx-tor';

/**
 * Rede de supernós (ADR 0020 e 0023). Não existe supernó "principal": perfil, nome#tag, posts, backup E a mailbox
 * ficam nos K supernós mais próximos de cada chave. O app só precisa de por onde ENTRAR na rede.
 *
 * Configuração: app.json → expo.extra.supernode.seeds (lista de .onion). Qualquer supernó serve de entrada; os
 * outros são descobertos e guardados no aparelho. `onion` (formato antigo, de quando havia um supernó fixo) ainda
 * é aceito, como mais uma semente.
 */
const raw = (Constants.expoConfig?.extra as { supernode?: { seeds?: unknown; onion?: unknown } } | undefined)?.supernode;

export const netSeeds: string[] = [...(Array.isArray(raw?.seeds) ? raw.seeds : []), raw?.onion]
  .filter((s): s is string => typeof s === 'string')
  .map((s) => s.trim().replace(/\.onion$/, ''))
  .filter((s, i, a) => /^[a-z2-7]{56}$/.test(s) && a.indexOf(s) === i);

try {
  OnyxTor?.netSetSeeds(netSeeds);
} catch {
  // APK antigo sem a rede (Fase 5.0b).
}
