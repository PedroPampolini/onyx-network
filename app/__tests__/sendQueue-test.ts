import { BACKOFF_MS, backoffFor, createLock } from '../src/features/feed/sendQueue';

describe('fila de envio: espera entre tentativas', () => {
  it('cresce 10 s → 30 s → 1 min → 2 min → 5 min e para em 5 min', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(backoffFor)).toEqual([10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000]);
  });
  it('tentativa negativa vale como a primeira', () => {
    expect(backoffFor(-1)).toBe(BACKOFF_MS[0]);
  });
});

describe('fila de envio: cadeado (uma publicação por vez)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('roda uma por vez, na ordem de chegada', async () => {
    const exclusive = createLock();
    const log: string[] = [];
    let running = 0;
    const job = (name: string) =>
      exclusive(async () => {
        running++;
        expect(running).toBe(1);
        log.push(`início ${name}`);
        await tick();
        log.push(`fim ${name}`);
        running--;
        return name;
      });
    await expect(Promise.all([job('a'), job('b'), job('c')])).resolves.toEqual(['a', 'b', 'c']);
    expect(log).toEqual(['início a', 'fim a', 'início b', 'fim b', 'início c', 'fim c']);
  });

  it('uma que falha não trava as seguintes, e o erro volta só para quem chamou', async () => {
    const exclusive = createLock();
    const first = exclusive(async () => {
      throw new Error('supernó fora');
    });
    const second = exclusive(async () => 'ok');
    await expect(first).rejects.toThrow('supernó fora');
    await expect(second).resolves.toBe('ok');
  });
});
