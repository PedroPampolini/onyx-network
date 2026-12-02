# 0020 — Rede de supernós: Kademlia, registros assinados e entrada controlada

- **Status:** aceita (2026-12-01)
- **Contexto:** Fase 5 ([fase-5.md](../fase-5.md)). Até aqui havia **um** supernó, configurado no app. Agora
  qualquer pessoa pode rodar um supernó (código aberto), então:
  - não pode existir supernó especial;
  - nenhum supernó pode guardar dados sensíveis.

## Decisão

### 1. O que um supernó guarda
Um supernó guarda só dois tipos de dado:
- **dados públicos assinados pelo autor**;
- **dados cifrados pelo aparelho**, que o supernó não consegue abrir.

Ele nunca guarda:
- quem leu o quê;
- quem segue quem;
- conteúdo de conversa;
- qualquer dado privado.

O admin de cada supernó mostra exatamente o que um operador vê, e serve também para auditar isso.

### 2. Registros
O formato é `{v:1, type, author, ts, body, sig}`:
- `sig = Ed25519(raiz, "onyx-rec-v1|" + canon({v,type,author,ts,body}))`.
- `canon` é um JSON canônico:
  - chaves em ordem crescente, só `[a-z0-9_]`;
  - números só inteiros;
  - strings escapadas como o `JSON.stringify`;
  - sem espaços.

  O Kotlin precisa reproduzir os mesmos bytes, e os vetores de teste vêm na 5.0b.

Tipos desta etapa:

| tipo | corpo | chave no DHT | regra |
|---|---|---|---|
| `head` | `{seq, hash}` | `SHA-256("log:"+autor)` | substitui só se `seq` maior |
| `entry` | `{seq, prev, kind: post\|delete, text\|target}` | `SHA-256("log:"+autor)` | uma por `seq`, imutável; outra com o mesmo `seq` é conflito |
| `backup` | `{blob: "obk1.…"}` | `SHA-256("backup:"+autor)` | substitui só se `ts` maior |

- O log é encadeado: `prev` é o hash (SHA-256 do JSON canônico completo) da entrada anterior.
- **Apagar** é uma entrada `delete {target}`:
  - o supernó apaga o conteúdo do alvo e mantém só a marca, para o log não ficar com buraco;
  - se o post chegar depois do apagamento (por replicação), ele entra direto como apagado.
- Os registros são **validados antes de gravar** (assinatura, formato, tamanho). Gravar não exige identificação: a
  assinatura do registro prova a autoria.
- **Cota:** 20 MB por autor em cada supernó. Acima disso, as entradas mais antigas saem; head, backup e apagamentos
  nunca saem. O celular do autor guarda o log completo e republica.

### 3. Kademlia
- ID do supernó: `SHA-256(chave pública)`. Distância XOR.
- **Parâmetros:** K = 3 réplicas, α = 3 buscas em paralelo, k-buckets de 8. Com o bucket cheio, quem é antigo e
  ainda responde fica.
- **Busca iterativa** em vários saltos (`net.find_node`). Numa rede pequena, ela termina em 1 salto.
- **Refresh:** a cada ciclo de replicação, o supernó busca o próprio ID e um ID aleatório. Só o próprio ID não
  basta: a busca devolve no máximo 8 supernós, e quem entrou durante a quarentena de outro nunca seria anunciado
  a ele. Isso apareceu com 10 supernós.
- **Registro de supernó:** `{v, key, addr, name, ver, ts, sig}`, assinado pela chave do supernó.

### 4. Entrada de um supernó
1. **Pedido:** `net.join {rec}` para **qualquer** supernó.
2. **Checagem de volta:** quem recebe conecta em `rec.addr` e pede a assinatura de
   `"onyx-node-chal-v1|nonce|addr"`. Isso prova duas coisas: que o endereço existe e que quem está lá tem a chave.
3. **Quarentena:** o supernó novo fica em observação por um tempo, recebendo pings. Duas falhas seguidas o
   eliminam. Enquanto está em quarentena:
   - não é indicado a ninguém;
   - não conta entre os K de nenhuma chave.
4. **Ativação:** quem passa na quarentena vira ativo, e quem o aceitou manda `net.announce` aos outros. **Cada um
   refaz a checagem de volta** e só aceita anúncio de um supernó que ele mesmo já considera ativo.
5. **Descoberta:** um supernó citado numa busca por um par ativo é aceito depois da checagem de volta.
6. **Limites por janela:**
   - entradas e anúncios no total;
   - anúncios por anunciante;
   - descobertas.

   Há também uma espera entre pedidos repetidos do mesmo endereço ou da mesma chave.
7. **Saída:** quem não responde pelo prazo máximo sai da tabela.
8. **Rebalanceamento:**
   - cada supernó compara periodicamente o que guarda com os K responsáveis (`sync.offer` → `want` →
     `rec.putMany`);
   - quem deixou de ser responsável entrega o que guardava e só apaga depois de um prazo, quando todos os
     responsáveis confirmaram.

| prazo | produção | cluster de teste |
|---|---|---|
| quarentena | 1 h | 60 s |
| ping | 5 min | 15 s |
| removido sem resposta | 24 h | 3 min |
| replicação | 10 min | 30 s |
| entrega antes de apagar | 24 h | 5 min |
| janela dos limites | 1 h (10 entradas, 5 por anunciante, 200 descobertas) | 5 min (10, 10, 200) |

### 5. Transporte e sessões
- Supernó ↔ supernó: WebSocket pelo Tor. Cada supernó tem **porta SOCKS própria** (`SocksPort 127.0.0.1:<auto>`).
- **Sessão anônima** (`{t:"anon"}`), sem identidade, para tudo da rede. As operações são:
  - `net.challenge`, `net.join`, `net.announce`, `net.find_node` e `net.seeds`;
  - `rec.put`, `rec.putMany`, `rec.get`, `log.get` e `sync.offer`.

  Os apps vão usar a mesma sessão para ler e gravar, sem dizer quem são.
- A sessão autenticada (handshake de raiz) continua só para a mailbox e o backup atuais.
- **Modo direto** (`NET_TRANSPORT=direct`, só `127.0.0.1`), sem Tor. Existe para testes automáticos e para o
  `cluster --direto`.

### 6. Admin e cluster
- **Admin:** HTTP em `127.0.0.1` com token salvo em `DATA_DIR/admin.json`. Nunca fica exposto pelo `.onion`.
- **`npm run cluster`:** sobe N supernós isolados em `cluster/snN`, cada um com banco, chave, Tor, portas e log
  próprios.
- **`npm run painel`:** painel em `http://localhost:7000`.

## Riscos conhecidos
- **Sybil perto de uma chave:** dá para gerar chaves até cair perto de `H("log:"+vítima)`.
  - O pior caso é **esconder** posts, nunca forjá-los.
  - Mitigações:
    - leitura em mais de um dos K;
    - republicação pelo autor;
    - quarentena e limites.
  - A avaliar: preferir supernós mais antigos ao escolher os K.
- **Descoberta sem quarentena:** um supernó malicioso já ativo pode citar outros supernós dele em buscas. Eles ainda
  passam pela checagem de volta e pelo limite de descobertas, mas não pela quarentena.
  - Possível evolução: "tickets" de admissão assinados por quem fez a quarentena, com limite por emissor.
- **Eclipse de um supernó novo** (ele só conhece supernós maliciosos): mitigado com várias sementes e a checagem de
  volta.
- **Latência do Tor:** cada salto custa segundos. O app vai guardar em cache os K de cada autor.

## Consequências
- O backend ganhou `src/net/` (canon, nodeRecord, records, store, transport, network), `src/admin.ts`,
  `scripts/cluster*.ts` e `scripts/panel.*`.
- O app ainda não usa a rede. A 5.0b traz o cliente (Kotlin) e o backup nos K.
- O cartório (ADR 0015) continua até a 5a (ADR 0021, `nome#tag`).
