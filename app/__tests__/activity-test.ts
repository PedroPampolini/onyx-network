/**
 * Adiantamento com a rede ociosa (net/activity.ts): uma tarefa por vez, só com o nó pronto e depois de 1,5 s sem
 * nada que a pessoa esteja esperando.
 */
type Activity = typeof import('../src/features/net/activity');

function load(status: () => string = () => 'ready') {
  jest.resetModules();
  const { nodeStore } = require('../src/features/node/nodeStore') as typeof import('../src/features/node/nodeStore');
  jest.spyOn(nodeStore, 'getSnapshot').mockImplementation(() => ({ state: { status: status() } }) as never);
  return require('../src/features/net/activity') as Activity;
}

/** Tarefa que só termina quando o teste manda. */
function deferredTask(log: string[], name: string) {
  let done!: () => void;
  const run = jest.fn(
    () =>
      new Promise<void>((r) => {
        log.push(name);
        done = r;
      }),
  );
  return { run, finish: () => done() };
}

// Carregar (e transpilar) a cadeia de módulos uma vez, fora do tempo de cada teste: no runner da CI isso leva segundos.
beforeAll(() => {
  require('../src/features/node/nodeStore');
  require('../src/features/net/activity');
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('adiantamento com a rede ociosa', () => {
  it('não roda enquanto a pessoa espera algo, e só 1,5 s depois que terminou', async () => {
    const a = load();
    const log: string[] = [];
    let release!: () => void;
    const waiting = a.fg(new Promise<void>((r) => (release = r)));
    a.prefetch('perfil:ana', async () => void log.push('perfil:ana'));
    expect(a.netBusy()).toBe(true);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(log).toEqual([]);

    release();
    await waiting;
    await jest.advanceTimersByTimeAsync(1_000);
    expect(log).toEqual([]);
    await jest.advanceTimersByTimeAsync(600);
    expect(log).toEqual(['perfil:ana']);
  });

  it('uma tarefa por vez, na ordem; "front" passa na frente', async () => {
    const a = load();
    const log: string[] = [];
    const t1 = deferredTask(log, 'a');
    const t2 = deferredTask(log, 'b');
    const t3 = deferredTask(log, 'tela');
    a.prefetch('a', t1.run);
    a.prefetch('b', t2.run);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(log).toEqual(['a']);
    a.prefetch('tela', t3.run, { front: true });
    t1.finish();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(log).toEqual(['a', 'tela']);
    t3.finish();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(log).toEqual(['a', 'tela', 'b']);
  });

  it('a mesma chave não entra duas vezes na fila', async () => {
    const a = load();
    const run = jest.fn(async () => {});
    a.prefetch('refs:post1', run);
    a.prefetch('refs:post1', run);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('tarefa que falha não para a fila', async () => {
    const a = load();
    const ok = jest.fn(async () => {});
    a.prefetch('ruim', async () => {
      throw new Error('timeout no Tor');
    });
    a.prefetch('boa', ok);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('com o nó ainda conectando, espera; quando fica pronto, roda', async () => {
    let status = 'starting';
    const a = load(() => status);
    const run = jest.fn(async () => {});
    a.prefetch('feed', run);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(run).not.toHaveBeenCalled();
    status = 'ready';
    await jest.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
