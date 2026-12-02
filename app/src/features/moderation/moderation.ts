import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

import { contactsStore } from '../contacts/useContacts';

/**
 * Moderação PESSOAL (Fase 5e): tudo fica só neste aparelho e ninguém fica sabendo.
 *  - Silenciar alguém: some do feed, da busca e das respostas (o perfil ainda abre, com aviso).
 *  - Filtro de palavras: posts e respostas com essas palavras somem (sem acento e sem diferenciar maiúsculas).
 *  - Contatos bloqueados no chat também somem da parte social.
 * Não existe moderação global: cada operador de supernó decide o que guarda (admin "bloquear"), e o autor continua
 * nos outros supernós.
 */
type Muted = { root: string; label: string; at: number };
type State = { muted: Muted[]; words: string[] };

const KEY = 'onyx.moderation.v1';

function read(): State {
  try {
    const t = Storage.getItemSync(KEY);
    const j = t ? (JSON.parse(t) as Partial<State>) : {};
    return { muted: Array.isArray(j.muted) ? j.muted : [], words: Array.isArray(j.words) ? j.words : [] };
  } catch {
    return { muted: [], words: [] };
  }
}

let state: State = read();
const listeners = new Set<() => void>();
function save(next: State) {
  state = next;
  try {
    Storage.setItemSync(KEY, JSON.stringify(next));
  } catch {
    /* segue em memória */
  }
  listeners.forEach((l) => l());
}

export const normalizeText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const moderation = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  getSnapshot: () => state,

  isMuted: (root: string) => state.muted.some((m) => m.root === root),
  mute(root: string, label: string) {
    if (moderation.isMuted(root)) return;
    save({ ...state, muted: [{ root, label, at: Date.now() }, ...state.muted] });
  },
  unmute(root: string) {
    save({ ...state, muted: state.muted.filter((m) => m.root !== root) });
  },

  addWord(raw: string) {
    const w = normalizeText(raw).trim();
    if (w.length < 2 || state.words.includes(w)) return;
    save({ ...state, words: [...state.words, w] });
  },
  removeWord(w: string) {
    save({ ...state, words: state.words.filter((x) => x !== w) });
  },

  /** Esconder esta pessoa / este texto? (silenciado, contato bloqueado, ou palavra filtrada) */
  hides(root: string, text?: string | null): boolean {
    if (state.muted.some((m) => m.root === root)) return true;
    if (contactsStore.byRoot(root)?.status === 'blocked') return true;
    if (text && state.words.length) {
      const t = normalizeText(text);
      if (state.words.some((w) => t.includes(w))) return true;
    }
    return false;
  },
};

export function useModeration(): State {
  return useSyncExternalStore(moderation.subscribe, moderation.getSnapshot);
}
