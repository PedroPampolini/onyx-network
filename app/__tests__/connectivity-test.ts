type Handler = (e: { online: boolean }) => void;

/** Carrega connectivity.ts com um nó nativo falso (o real só existe no APK). */
function load(native: { isOnline?: () => boolean } | null) {
  let handler: Handler = () => {};
  jest.resetModules();
  jest.doMock('../modules/onyx-tor', () => ({
    OnyxTor: native && { ...native, addListener: (_: string, h: Handler) => ((handler = h), { remove() {} }) },
  }));
  const mod = require('../src/features/net/connectivity') as typeof import('../src/features/net/connectivity');
  return { ...mod, emit: (online: boolean) => handler({ online }) };
}

afterEach(() => jest.dontMock('../modules/onyx-tor'));

describe('internet do aparelho', () => {
  it('APK antigo (sem a função nativa): "não sei" (null), e o app segue como antes', () => {
    const c = load({});
    expect(c.isOnline()).toBeNull();
  });

  it('sem nó nativo (Expo Go / testes): null', () => {
    expect(load(null).isOnline()).toBeNull();
  });

  it('acompanha os avisos do Android', () => {
    const c = load({ isOnline: () => true });
    expect(c.isOnline()).toBe(true);
    c.emit(false);
    expect(c.isOnline()).toBe(false);
    c.emit(true);
    expect(c.isOnline()).toBe(true);
  });

  it('"internet voltou" dispara só na passagem de sem internet para com internet', () => {
    const c = load({ isOnline: () => true });
    const back = jest.fn();
    const off = c.onBackOnline(back);
    c.emit(true); // já estava online
    expect(back).not.toHaveBeenCalled();
    c.emit(false);
    c.emit(true);
    expect(back).toHaveBeenCalledTimes(1);
    off();
    c.emit(false);
    c.emit(true);
    expect(back).toHaveBeenCalledTimes(1);
  });
});
