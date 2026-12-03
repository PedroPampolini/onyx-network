const ts = () => new Date().toISOString().slice(11, 19);

/** Log mínimo. Nunca registrar conteúdo de usuário além do necessário (privacidade). */
export const log = {
  info: (m: string) => console.log(`${ts()}  ${m}`),
  warn: (m: string) => console.warn(`${ts()}  ! ${m}`),
  error: (m: string) => console.error(`${ts()}  ✖ ${m}`),
};
