import { useSyncExternalStore } from 'react';

import { nodeStore } from './nodeStore';

export type { ChatMessage, LogLine } from './nodeStore';

/** Acesso reativo ao estado do nó (store global, sobrevive à navegação). */
export function useOnyxNode() {
  return useSyncExternalStore(nodeStore.subscribe, nodeStore.getSnapshot);
}
