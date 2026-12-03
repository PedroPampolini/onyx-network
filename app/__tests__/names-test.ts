import vectors from '../../protocol/test-vectors/v1.json';
import { NAME_RE, nameProblem, normalizeName } from '../src/features/profile/profileStore';

// Os mesmos casos que o supernó (TypeScript) gera e o Kotlin confere: se o app divergir, a busca e a tag quebram.
describe('nomes: mesma regra do supernó e do Kotlin (protocol/test-vectors)', () => {
  it.each(vectors.profile.names)('"$input" → "$normalized" (válido: $valid)', ({ input, normalized, valid }) => {
    expect(normalizeName(input)).toBe(normalized);
    expect(NAME_RE.test(normalized)).toBe(valid);
    expect(nameProblem(normalized) === null).toBe(valid);
  });
});

describe('nameProblem: mensagens para a pessoa', () => {
  it.each([
    ['ab', 'pelo menos 3 caracteres'],
    ['a'.repeat(21), 'no máximo 20 caracteres'],
    ['ana b', 'só letras, números, "_" e "."'],
    ['.ana', 'o ponto não pode ficar no começo, no fim nem repetido'],
    ['ana.', 'o ponto não pode ficar no começo, no fim nem repetido'],
    ['a..b', 'o ponto não pode ficar no começo, no fim nem repetido'],
  ])('%s', (name, problem) => {
    expect(nameProblem(name)).toBe(problem);
  });

  it('aceita letras, números, "_" e "." no meio', () => {
    expect(nameProblem('pedro_99.x')).toBeNull();
  });
});
