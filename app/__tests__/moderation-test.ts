import { contactsStore } from '../src/features/contacts/useContacts';
import { moderation, normalizeText } from '../src/features/moderation/moderation';

const ANA = 'raiz-da-ana';
const BRUNO = 'raiz-do-bruno';

afterEach(() => {
  jest.restoreAllMocks();
  moderation.unmute(ANA);
  moderation.unmute(BRUNO);
  for (const w of [...moderation.getSnapshot().words]) moderation.removeWord(w);
});

describe('moderação pessoal', () => {
  it('silenciar esconde a pessoa; reativar mostra de novo', () => {
    expect(moderation.hides(ANA)).toBe(false);
    moderation.mute(ANA, 'ana#123456');
    expect(moderation.isMuted(ANA)).toBe(true);
    expect(moderation.hides(ANA, 'qualquer texto')).toBe(true);
    expect(moderation.hides(BRUNO)).toBe(false);
    moderation.unmute(ANA);
    expect(moderation.hides(ANA)).toBe(false);
  });

  it('silenciar duas vezes não duplica', () => {
    moderation.mute(ANA, 'ana');
    moderation.mute(ANA, 'ana');
    expect(moderation.getSnapshot().muted.filter((m) => m.root === ANA)).toHaveLength(1);
  });

  it('filtro de palavras ignora acento e maiúsculas, nos dois lados', () => {
    moderation.addWord('Política');
    expect(moderation.getSnapshot().words).toEqual(['politica']);
    expect(moderation.hides(BRUNO, 'Falando de POLITICA hoje')).toBe(true);
    expect(moderation.hides(BRUNO, 'sobre política')).toBe(true);
    expect(moderation.hides(BRUNO, 'sobre futebol')).toBe(false);
    expect(moderation.hides(BRUNO)).toBe(false);
  });

  it('palavra curta demais ou repetida não entra', () => {
    moderation.addWord('a');
    moderation.addWord('gato');
    moderation.addWord('GATO');
    expect(moderation.getSnapshot().words).toEqual(['gato']);
  });

  it('contato bloqueado no chat some também da parte social', () => {
    jest.spyOn(contactsStore, 'byRoot').mockImplementation((root) => (root === BRUNO ? ({ root, status: 'blocked' } as never) : undefined));
    expect(moderation.hides(BRUNO)).toBe(true);
    expect(moderation.hides(ANA)).toBe(false);
  });

  it('normalizeText tira acentos e põe em minúsculas', () => {
    expect(normalizeText('ÁÉÍÕÜ Ção')).toBe('aeiou cao');
  });
});

describe('moderação: fica guardada no aparelho', () => {
  it('ao reabrir o app, silenciados e palavras continuam', () => {
    moderation.mute(ANA, 'ana');
    moderation.addWord('spam');
    jest.isolateModules(() => {
      const fresh = require('../src/features/moderation/moderation') as typeof import('../src/features/moderation/moderation');
      expect(fresh.moderation.isMuted(ANA)).toBe(true);
      expect(fresh.moderation.getSnapshot().words).toEqual(['spam']);
    });
  });
});
