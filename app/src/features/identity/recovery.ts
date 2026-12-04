import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

/**
 * Recuperação da conta depois de restaurar a frase. Enquanto estiver ativa, o app mostra a tela "Recuperando sua
 * conta" com cada etapa. Quem faz o trabalho são as partes de sempre (backup de contatos, perfil, posts), que
 * informam aqui o andamento; a etapa "rede" vem do estado do nó, na própria tela.
 *
 * Fica gravado no aparelho: se o app fechar no meio, a tela volta e as etapas rodam de novo.
 */
export type StepId = 'backup' | 'profile' | 'posts';
export type StepStatus = 'wait' | 'run' | 'ok' | 'none' | 'fail';
export type Step = { status: StepStatus; detail?: string };
export type RecoveryState = { active: boolean; steps: Record<StepId, Step> };

const KEY = 'onyx.recovery.active';
const fresh = (): Record<StepId, Step> => ({ backup: { status: 'wait' }, profile: { status: 'wait' }, posts: { status: 'wait' } });

function readActive(): boolean {
  try {
    return Storage.getItemSync(KEY) === '1';
  } catch {
    return false;
  }
}

let state: RecoveryState = { active: readActive(), steps: fresh() };
const listeners = new Set<() => void>();
const set = (next: RecoveryState) => {
  state = next;
  listeners.forEach((l) => l());
};

/** Etapa terminada (com ou sem algo para trazer). Uma que falhou ainda vai tentar de novo. */
export const stepDone = (s: Step) => s.status === 'ok' || s.status === 'none';

export const recovery = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  getSnapshot: () => state,
  isActive: () => state.active,

  /** Chamado ao restaurar a frase, antes de o app abrir. */
  begin() {
    Storage.setItemSync(KEY, '1');
    set({ active: true, steps: fresh() });
  },

  /** Andamento de uma etapa. Fora da recuperação, não faz nada. Uma etapa concluída não volta a "rodando". */
  report(id: StepId, status: StepStatus, detail?: string) {
    if (!state.active) return;
    const cur = state.steps[id];
    if (stepDone(cur) && (status === 'run' || status === 'fail')) return;
    set({ ...state, steps: { ...state.steps, [id]: { status, detail } } });
  },

  allDone: () => (Object.values(state.steps) as Step[]).every(stepDone),

  /** A pessoa entrou no app (tudo pronto ou "continuar sem esperar"). O que faltar continua por trás. */
  finish() {
    Storage.removeItemSync(KEY);
    set({ active: false, steps: state.steps });
  },
};

export function useRecovery(): RecoveryState {
  return useSyncExternalStore(recovery.subscribe, recovery.getSnapshot);
}
