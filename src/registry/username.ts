/**
 * Regras de @username (ADR 0003 + decisões do proprietário):
 * - globalmente único, IMUTÁVEL, sem diferenciar maiúsculas (sempre guardado minúsculo);
 * - 3 a 20 caracteres a-z, 0-9 e _ (só ASCII: evita nomes visualmente iguais com letras de outros alfabetos).
 * O app aplica a mesma normalização enquanto o usuário digita.
 */
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

const RESERVED = new Set([
  'admin', 'administrador', 'root', 'onyx', 'suporte', 'support', 'help', 'ajuda', 'sistema', 'system',
  'moderador', 'moderator', 'mod', 'staff', 'oficial', 'official', 'security', 'seguranca', 'tor', 'null',
  'undefined', 'everyone', 'todos', 'supernode', 'superno', 'registry', 'cartorio',
]);

/** Normaliza o que o usuário digitou: tira espaços e "@" inicial, minúsculas. */
export const normalizeUsername = (input: string): string => input.trim().replace(/^@+/, '').toLowerCase();

export type UsernameProblem = 'formato' | 'reservado';

export function validateUsername(u: string): UsernameProblem | null {
  if (!USERNAME_RE.test(u)) return 'formato';
  if (RESERVED.has(u) || /^_+$/.test(u)) return 'reservado';
  return null;
}

export const USERNAME_PROBLEM_TEXT: Record<UsernameProblem, string> = {
  formato: 'use de 3 a 20 caracteres: letras minúsculas, números e _',
  reservado: 'esse nome é reservado',
};
