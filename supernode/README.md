# Supernó do Onyx

Supernó do Onyx em Node.js + TypeScript. Vários supernós formam uma rede (Kademlia) que guarda perfis, nomes
(`nome#tag`), posts e backups como registros **assinados pelo autor** ou **cifrados pelo aparelho**. Também faz
mailbox para quem está offline (a caixa de cada pessoa fica nos 3 supernós mais próximos dela na rede, ADR 0023). Fala o mesmo protocolo dos celulares e é acessível **só por `.onion`**.

## Rodar (desenvolvimento, Windows, sem Docker)
```bash
npm install
npm run setup:tor   # 1ª vez: baixa o Tor Expert Bundle oficial para ./tor-bin (confere SHA-256)
npm start           # sobe o Tor + o servidor; imprime o .onion e a chave do supernó
```
- `npm test` — testes de protocolo, handshake, mailbox, backup, registros, tag/perfil, rede de supernós e observador
  (os arquivos rodam em sequência: a rede usa prazos curtos e a tag usa Argon2).
- `npm run vectors` — regenera `../protocol/test-vectors/v1.json` (vetores conferidos pelo Kotlin do app).
- `npm run typecheck`.

Configuração opcional em `.env` (ver `.env.example`): `PORT` (0 = automática), `DATA_DIR`, `NODE_NAME`,
`TOR_MODE` (`spawn` | `external`), `TOR_BIN`, `TOR_HOSTNAME_FILE`.

## Rede de supernós (Fase 5 — ADR 0020)
Vários supernós formam uma rede Kademlia (K=3 réplicas). Cada um guarda só registros **públicos assinados** pelo
autor ou **cifrados** pelo aparelho. Um supernó novo entra pedindo a **qualquer** supernó (`SEEDS`), passa pela
checagem de volta e pela quarentena, e depois é anunciado aos outros.

Variáveis: `SEEDS` (endereços, vírgula), `NET_PROFILE` (`prod` | `test`), `NET_TRANSPORT` (`tor` | `direct`),
`SOCKS_PORT` (0 = automática), `ADMIN_PORT` (0 = automática, -1 = desligado).

### Cluster local (teste com vários supernós)
```bash
npm run cluster -- up 6          # sn1..sn6 pelo Tor (sn1 começa a rede; os outros entram por ele)
npm run painel                   # http://localhost:7000 — grafo, logs ao vivo, comandos, botões
npm run cluster -- status        # tabela
npm run cluster -- logs sn3      # log ao vivo de um (sem nome: todos com prefixo)
npm run cluster -- sn3 peers     # comandos de admin: peers, conectados, registros, posts, responsavel,
                                 #   joins, stats, replicar, pingar, teste-publicar, teste-join-falso, ajuda
npm run cluster -- add --via sn4 # 7º supernó entrando pelo sn4
npm run cluster -- add --fake    # pedido com .onion inexistente (recusado)
npm run cluster -- add --flood 20
npm run cluster -- stop sn3 | start sn3 | down
npm run cluster -- remove sn3 --confirmar   # para e apaga um supernó
npm run cluster -- reset --confirmar        # para todos e apaga cluster/
```
Cada instância fica isolada em `cluster/snN/` (banco, chave, Tor, `.onion`, portas e `log.txt` próprios).
`up 6 --direto` roda sem Tor (teste rápido). `CLUSTER_DIR` troca a pasta do cluster.
No painel: **Banco geral** (todos os bancos juntos: onde cada autor está × onde deveria estar) e, em cada
supernó, o **Banco de dados** (qualquer tabela, com filtro). Os bancos são lidos do arquivo, só leitura, então
funcionam com o supernó parado.

### Observador da rede (painel só leitura, para produção)
```bash
npm run observador               # sementes do app.json, pelo Tor → http://localhost:7100
npm run observador -- --cluster  # aponta para o cluster local
```
Não é supernó: explora devagar (1 busca por intervalo), guarda o que viu em cache (`observer/`) e mostra o
tamanho estimado da rede, os supernós vistos e vivos, as versões, a divulgação de um supernó e a saúde de um autor.

## Dados (`./data`, fora do git)
- `identity.json` — **chaves do supernó. Faça backup.** Perder = o supernó vira outro (outro ID e `.onion`).
- `supernode.db` — registros da rede, tabela de supernós, mailbox, backups, últimos cartões.
- `tor/hs` — chave do Onion Service (`.onion` fixo).

## Rodar em produção (Docker)
```bash
npm run create-supernode -- vps1   # pasta pronta em ../onyx-supernodes/vps1 (fora do git); entra nas sementes do app
# no servidor, dentro da pasta:
docker compose up -d --build
```
O `.onion` e a chave saem na hora; não precisa abrir porta. Passo a passo (VPS gratuita, Oracle, em casa):
[`../docs/supernode-deploy.md`](../docs/supernode-deploy.md).

- **Healthcheck:** `GET /health` (JSON: nome, versão, `.onion`, tempo no ar, Tor, supernós ativos; nada de usuários)
  e `GET /` (página curta), na mesma porta do WebSocket, ou seja, em `http://<onion>.onion/health`.
- **Admin:** `npm run admin -- status|peers|ajuda` (no Docker: `docker compose exec supernode npm run admin -- …`).
- Também dá para rodar o Tor em outro container: `TOR_MODE=external` + `PORT` fixa + `TOR_HOSTNAME_FILE`.

## Estrutura
```
src/main.ts            inicialização
src/config.ts          variáveis de ambiente
src/tor.ts             Tor (spawn/external) e Onion Service
src/server.ts          WebSocket: handshake + RPC
src/identity.ts        chaves do supernó
src/onionKey.ts        chave do .onion gerada antes do Tor (create-supernode)
src/protocol/          cartão, handshake, crypto (idênticos ao app)
src/net/               rede de supernós: Kademlia, entrada, registros, replicação, transporte (Tor/direto)
src/admin.ts           admin local (127.0.0.1 + token)
scripts/               setup-tor, gen-vectors, cluster, painel, admin, create-supernode
Dockerfile, docker/    imagem (Node 22 + Tor) e entrypoint
test/                  node:test
```

Decisões: `../docs/decisions/0004`, `0014`, `0016`, `0019`, `0020`, `0021` (o cartório do `0015` foi removido). Licença: AGPL-3.0-or-later.
