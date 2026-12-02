/**
 * JSON canônico (ADR 0020): o que é assinado em registros da rede.
 * - chaves de objeto em ordem crescente (só ASCII [a-z0-9_]);
 * - números só inteiros seguros (nada de float: o Kotlin precisa reproduzir os mesmos bytes);
 * - strings escapadas exatamente como o JSON.stringify do ECMAScript;
 * - sem espaços; `undefined` não é aceito.
 */
const KEY_RE = /^[a-z0-9_]{1,32}$/;

export class CanonError extends Error {}

export function canon(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return JSON.stringify(v);
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) throw new CanonError('número não inteiro');
      return String(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).sort();
      return (
        '{' +
        keys
          .map((k) => {
            if (!KEY_RE.test(k)) throw new CanonError('chave inválida');
            if (o[k] === undefined) throw new CanonError('valor indefinido');
            return JSON.stringify(k) + ':' + canon(o[k]);
          })
          .join(',') +
        '}'
      );
    }
    default:
      throw new CanonError('tipo não suportado');
  }
}

/** Confere que `o` é um objeto simples só com as chaves permitidas. */
export function onlyKeys(o: unknown, allowed: string[]): o is Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  return Object.keys(o).every((k) => allowed.includes(k));
}
