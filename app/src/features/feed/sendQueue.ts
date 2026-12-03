/**
 * Peças puras da fila de envio (feed.ts), separadas para teste.
 */

/** Espera antes da próxima tentativa: 10 s, 30 s, 1 min, 2 min e depois 5 min para sempre. */
export const BACKOFF_MS = [10_000, 30_000, 60_000, 120_000, 300_000] as const;
export const backoffFor = (attempt: number) => BACKOFF_MS[Math.min(Math.max(0, attempt), BACKOFF_MS.length - 1)];

/**
 * Cadeado: as funções passadas rodam uma por vez, na ordem em que chegaram. Uma que falha não trava as seguintes
 * (o erro volta só para quem chamou).
 */
export function createLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}
