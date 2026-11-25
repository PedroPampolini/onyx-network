# Onyx-Backend (supernó)

Supernó **opcional** do Onyx em Node.js + TypeScript: cartório de `@username` + log de transparência e busca.
Fala o mesmo protocolo dos celulares e é acessível **só por `.onion`**. O app funciona com ele offline
(só registrar/buscar username precisa dele).

## Rodar (desenvolvimento, Windows, sem Docker)
```bash
npm install
npm run setup:tor   # 1ª vez: baixa o Tor Expert Bundle oficial para ./tor-bin (confere SHA-256)
npm start           # sobe o Tor + o servidor; imprime o .onion e a chave do cartório
```
- `npm test` — 16 testes (protocolo, cartório, Merkle, handshake real por WebSocket).
- `npm run vectors` — regenera `../Onyx/protocol/test-vectors/v1.json` (vetores conferidos pelo Kotlin do app).
- `npm run typecheck`.

Configuração opcional em `.env` (ver `.env.example`): `PORT` (0 = automática), `DATA_DIR`, `NODE_NAME`,
`TOR_MODE` (`spawn` | `external`), `TOR_BIN`, `TOR_HOSTNAME_FILE`.

## Dados (`./data`, fora do git)
- `identity.json` — **chaves do supernó/cartório. Faça backup.** Perder = perder o cartório.
- `supernode.db` — usernames, log, últimos cartões.
- `tor/hs` — chave do Onion Service (`.onion` fixo).

## Docker (futuro)
Já previsto: `TOR_MODE=external` + `PORT` fixa; o Tor roda em outro container com
`HiddenServiceDir`/`HiddenServicePort 80 <supernode>:<PORT>` e compartilha o arquivo `hostname`
(`TOR_HOSTNAME_FILE`). O código não usa caminhos de Windows fixos.

## Estrutura
```
src/main.ts            inicialização
src/config.ts          variáveis de ambiente
src/tor.ts             Tor (spawn/external) e Onion Service
src/server.ts          WebSocket: handshake + RPC
src/identity.ts        chaves do supernó
src/protocol/          cartão, handshake, crypto (idênticos ao app)
src/registry/          username, certificado, Merkle, cartório
scripts/               setup-tor, gen-vectors
test/                  node:test
```

Decisões: `../Onyx/docs/decisions/0003`, `0004`, `0014`, `0015`. Licença: AGPL-3.0-or-later.
