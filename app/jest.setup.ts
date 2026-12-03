/**
 * Testes de lógica do app (Jest + jest-expo). O nó nativo (OnyxTor) não existe aqui: `requireOptionalNativeModule`
 * devolve null, como no Expo Go. O kv-store do expo-sqlite vira um mapa em memória.
 */
jest.mock('expo-sqlite/kv-store', () => {
  const mem = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItemSync: (k: string) => mem.get(k) ?? null,
      setItemSync: (k: string, v: string) => void mem.set(k, v),
      removeItemSync: (k: string) => void mem.delete(k),
      getItem: async (k: string) => mem.get(k) ?? null,
      setItem: async (k: string, v: string) => void mem.set(k, v),
      removeItem: async (k: string) => void mem.delete(k),
      clear: async () => mem.clear(),
    },
  };
});

// O banco cifrado (SQLCipher) só existe no aparelho. Os testes de lógica não chegam a abri-lo.
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => {
    throw new Error('banco indisponível nos testes');
  }),
  deleteDatabaseAsync: jest.fn(async () => {}),
}));
