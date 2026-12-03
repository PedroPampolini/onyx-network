import { nodeStore } from '../node/nodeStore';
import { isOnline } from './connectivity';

/**
 * Uso da rede (Tor) pelo app, para aproveitar a ociosidade.
 *
 *  - `fg(p)`: algo que a pessoa está ESPERANDO (abrir perfil, buscar, abrir conversa). Enquanto houver um em curso, o
 *    adiantamento fica parado para não disputar o Tor.
 *  - `prefetch(key, task)`: trabalho adiantado (interações dos posts na tela, perfis dos autores, atualizar o feed).
 *    Roda um por vez, só com o nó pronto e a rede ociosa há um tempinho. A mesma chave não entra duas vezes na fila;
 *    `front: true` passa na frente (o que está na tela agora).
 */

let inFlight = 0;
let lastFg = 0;
const IDLE_AFTER_MS = 1_500;
const MAX_QUEUE = 40;

type Task = { key: string; run: () => Promise<unknown> };
const queue: Task[] = [];
const queued = new Set<string>();
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;

export async function fg<T>(p: Promise<T> | (() => Promise<T>)): Promise<T> {
  inFlight++;
  try {
    return await (typeof p === 'function' ? p() : p);
  } finally {
    inFlight--;
    lastFg = Date.now();
    kick();
  }
}

export const netBusy = () => inFlight > 0;

export function prefetch(key: string, run: () => Promise<unknown>, opts: { front?: boolean } = {}) {
  if (queued.has(key)) {
    if (opts.front) {
      const i = queue.findIndex((t) => t.key === key);
      if (i > 0) queue.unshift(...queue.splice(i, 1));
    }
    return;
  }
  queued.add(key);
  if (opts.front) queue.unshift({ key, run });
  else queue.push({ key, run });
  // Fila cheia: descarta o mais antigo do fim (o que saiu da tela há mais tempo é o que menos importa).
  while (queue.length > MAX_QUEUE) {
    const t = queue.pop()!;
    queued.delete(t.key);
  }
  kick();
}

function kick() {
  if (running || timer || !queue.length) return;
  const wait = Math.max(200, IDLE_AFTER_MS - (Date.now() - lastFg));
  timer = setTimeout(() => {
    timer = null;
    void step();
  }, wait);
}

async function step() {
  if (running || !queue.length) return;
  if (inFlight > 0 || Date.now() - lastFg < IDLE_AFTER_MS) return kick();
  if (nodeStore.getSnapshot().state.status !== 'ready' || isOnline() === false) {
    timer = setTimeout(() => {
      timer = null;
      void step();
    }, 5_000);
    return;
  }
  const t = queue.shift()!;
  running = true;
  try {
    await t.run();
  } catch {
    /* adiantamento é só conveniência: falhou, a tela busca quando precisar */
  } finally {
    queued.delete(t.key);
    running = false;
    kick();
  }
}
