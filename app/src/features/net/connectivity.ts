import { useSyncExternalStore } from 'react';

import { OnyxTor } from '../../../modules/onyx-tor';

/**
 * Internet do aparelho (Wi-Fi ou dados), vinda do Android. O Tor não avisa quando a rede cai: sem isto o app
 * continuaria mostrando "Nó ativo" com o celular sem internet.
 *
 * `null` = não sei (APK antigo, sem a função nativa) → o app se comporta como antes.
 */
let online: boolean | null = null;
const listeners = new Set<() => void>();
const backOnline = new Set<() => void>();

function set(next: boolean) {
  const was = online;
  online = next;
  listeners.forEach((l) => l());
  if (was === false && next) backOnline.forEach((f) => f());
}

if (typeof OnyxTor?.isOnline === 'function') {
  try {
    online = OnyxTor.isOnline();
  } catch {
    online = null;
  }
  OnyxTor.addListener('onConnectivity', (e) => set(e.online));
}

export const isOnline = () => online;

/** Chamado quando a internet VOLTA (ex.: a fila de envio tenta na hora, sem esperar o intervalo). */
export function onBackOnline(f: () => void): () => void {
  backOnline.add(f);
  return () => backOnline.delete(f);
}

export function useOnline(): boolean | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => online,
  );
}
