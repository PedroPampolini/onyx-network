import Storage from 'expo-sqlite/kv-store';

import { recovery, stepDone } from '../src/features/identity/recovery';

describe('recuperação depois de restaurar a frase', () => {
  afterEach(() => {
    if (recovery.isActive()) recovery.finish();
  });

  it('fora da recuperação, o andamento é ignorado', () => {
    recovery.report('backup', 'ok', '3 contato(s)');
    expect(recovery.getSnapshot().active).toBe(false);
    expect(recovery.getSnapshot().steps.backup.status).toBe('wait');
  });

  it('fica gravada no aparelho até a pessoa entrar no app', () => {
    recovery.begin();
    expect(Storage.getItemSync('onyx.recovery.active')).toBe('1');
    recovery.finish();
    expect(Storage.getItemSync('onyx.recovery.active')).toBeNull();
    expect(recovery.isActive()).toBe(false);
  });

  it('termina quando todas as etapas acabam, com ou sem algo para trazer', () => {
    recovery.begin();
    recovery.report('backup', 'ok', '2 contato(s) · seguindo 1');
    recovery.report('profile', 'fail', 'a rede não respondeu');
    recovery.report('posts', 'none');
    expect(recovery.allDone()).toBe(false);
    recovery.report('profile', 'ok', 'ana#123456');
    expect(recovery.allDone()).toBe(true);
  });

  it('uma etapa concluída não volta a "rodando" nem a "falhou"', () => {
    recovery.begin();
    recovery.report('posts', 'ok', '4 post(s)');
    recovery.report('posts', 'run');
    recovery.report('posts', 'fail', 'x');
    expect(recovery.getSnapshot().steps.posts).toEqual({ status: 'ok', detail: '4 post(s)' });
  });

  it('recomeçar zera as etapas', () => {
    recovery.begin();
    recovery.report('backup', 'ok');
    recovery.begin();
    expect(Object.values(recovery.getSnapshot().steps).some(stepDone)).toBe(false);
  });
});
