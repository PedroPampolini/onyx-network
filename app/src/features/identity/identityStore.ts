import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

import { OnyxTor, type IdentityStatus } from '../../../modules/onyx-tor';
import { recovery } from './recovery';

/**
 * Estado da identidade local (as chaves ficam só no nativo/Keystore).
 *
 * `ready` = identidade existe E o usuário confirmou a frase de recuperação.
 * Se o app fechar no meio do onboarding (frase mostrada mas não confirmada),
 * a identidade incompleta é descartada: não dá para mostrar a frase de novo.
 */
export type IdentityState = IdentityStatus & { ready: boolean };

const CONFIRMED_KEY = 'onyx.identity.confirmedRoot';

function read(): IdentityState {
  const s = OnyxTor?.identityStatus() ?? { exists: false };
  let confirmed: string | null = null;
  try {
    confirmed = Storage.getItemSync(CONFIRMED_KEY);
  } catch {
    confirmed = null;
  }
  return { ...s, ready: s.exists && !!s.root && confirmed === s.root };
}

let state: IdentityState = read();
const listeners = new Set<() => void>();

function refresh() {
  state = read();
  listeners.forEach((l) => l());
}

function markConfirmed() {
  const s = OnyxTor?.identityStatus();
  if (s?.root) Storage.setItemSync(CONFIRMED_KEY, s.root);
}

export const identityStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  getSnapshot: () => state,

  /** Descarta identidade criada mas não confirmada (chamado na abertura do app). */
  async discardUnconfirmed() {
    if (state.exists && !state.ready) {
      await OnyxTor?.wipeIdentity();
      refresh();
    }
  },

  async create(name: string): Promise<string[]> {
    if (!OnyxTor) throw new Error('Módulo nativo indisponível neste build.');
    if (state.exists) await OnyxTor.wipeIdentity();
    return OnyxTor.createIdentity(name.trim());
  },

  /** Usuário confirmou as palavras: identidade passa a valer. */
  confirmCreated() {
    markConfirmed();
    refresh();
  },

  async restore(words: string, name: string) {
    if (!OnyxTor) throw new Error('Módulo nativo indisponível neste build.');
    if (state.exists) await OnyxTor.wipeIdentity();
    await OnyxTor.restoreIdentity(words, name.trim());
    recovery.begin(); // o app abre na tela "Recuperando sua conta"
    markConfirmed();
    refresh();
  },

  /** Relê o estado nativo. */
  refresh,

  async setName(name: string) {
    await OnyxTor?.setName(name.trim());
    refresh();
  },

  async wipe() {
    await OnyxTor?.wipeIdentity();
    Storage.removeItemSync(CONFIRMED_KEY);
    if (recovery.isActive()) recovery.finish();
    refresh();
  },
};

export function useIdentity(): IdentityState {
  return useSyncExternalStore(identityStore.subscribe, identityStore.getSnapshot);
}
