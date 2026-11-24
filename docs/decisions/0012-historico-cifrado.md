# 0012 — Histórico local cifrado (SQLCipher)

**Status:** aceita · 2026-11-23

## Decisão
- Contatos e mensagens ficam em `onyx-secure.db`, cifrado com **SQLCipher** (`expo-sqlite` com
  `useSQLCipher: true`).
- Chave: 32 bytes aleatórios gerados no nativo (`databaseKey()`), guardados cifrados pelo Android Keystore
  (`KeyVault`). Usada como chave bruta (`PRAGMA key = "x'…'"`), sem PBKDF2, porque já é aleatória.
- O app **se recusa a abrir** o banco se `PRAGMA cipher_version` não responder (build sem SQLCipher) — nunca
  grava histórico em texto claro por engano.
- Migrações numeradas por `PRAGMA user_version` (`src/features/storage/secureDb.ts`).
- Os contatos do banco antigo (`onyx.db`, Fase 1, sem cifra) são importados uma vez e o arquivo é apagado.

## Comportamento
- Últimas 200 mensagens por conversa carregadas ao abrir; não lidas persistidas (`seen`).
- Mensagem que estava "enviando" quando o app fechou vira **"falhou"** ao reabrir (não houve confirmação; o
  usuário reenvia). Isso cumpre "não simular garantias".
- Duplicatas (reenvio após reinício do remetente) ignoradas pela chave primária `id`.
- Apagar identidade apaga contatos e mensagens.

## Limitações
- A chave está presa ao aparelho (Keystore): restaurar a identidade em outro celular **não** traz o histórico.
  Backup cifrado do histórico: ver ADR 0009 (fase futura).
- Preferências (`expo-sqlite/kv-store`: tema, flag de onboarding) continuam num banco separado sem cifra — não
  contêm dados sensíveis.
- O banco só é escrito pela camada JS. Quando o nó rodar em segundo plano (ADR 0007), o nativo precisará de uma
  fila de entrada durável própria.
