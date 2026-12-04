# 0023 — Mailbox na rede: fim do supernó "principal"

- **Status:** aceita (2026-12-04)
- **Contexto:** até aqui, perfil, nome#tag, posts e backup já ficavam na rede de supernós (ADR 0020 a 0022). A
  **mailbox** (mensagens para quem está offline e pacotes de chaves Signal, ADR 0016) e o **cartão mais recente**
  continuavam num supernó fixo, escrito no `app.json` (`onion` + `registryKey`), o "supernó principal".
  - Se ele caísse, ninguém recebia mensagem offline nem iniciava conversa com quem estava offline.
  - Contrariava a regra do ADR 0020: **não pode existir supernó especial**.
  - Trocá-lo exigia APK novo.

  Esta decisão implementa a pendência "mailbox distribuída" da [fase-5.md](../fase-5.md).

## Decisão

### 1. Onde fica a caixa
A caixa de cada pessoa fica nos **K = 3 supernós mais próximos de `H("mbox:" + raiz)`** (busca Kademlia, como
qualquer chave da rede). Quem deposita e quem busca calculam os mesmos K. Nenhum supernó é especial e qualquer um
atende: o código do supernó já guardava caixas de qualquer raiz.

### 2. Sessão autenticada com cada um dos K
O app fala com cada supernó da caixa pela **sessão autenticada** de sempre (handshake de raiz, ADR 0016). O
registro do supernó na rede (`key`, `addr`) dá exatamente o que o handshake precisa: a raiz esperada e o `.onion`.
- **Retirar:** só o dono, que prova ser a raiz no handshake, em qualquer um dos K.
- **Depositar:** a identidade de quem deposita continua conhecida pelo supernó. Isso mantém o limite por remetente
  (100 pendentes por destinatário) sem inventar tokens.
- As operações não mudam: `mbox.put/fetch/ack` e `keys.put/get/count`.

### 3. Depósito replicado
- O envelope é cifrado **uma vez** e depositado nos K em paralelo, e também nas caixas em amigos (ADR 0018).
- **Basta um depósito dar certo.** Numa rede pequena, K pode ser 1 ou 2.
- A conversa mostra onde ficou guardada: "guardada · em 3 supernós + 1 amigo".
- **Nenhum supernó aceitou:** o app esquece os K em cache e busca de novo na próxima tentativa.

### 4. Retirada sem duplicar
- O dono busca em **todos** os K, em paralelo, e confirma (`mbox.ack`) em cada um o que aquele supernó entregou.
- A mesma mensagem vinda de outro supernó é reconhecida como duplicata (Signal `DuplicateMessageException` ou id já
  visto) e só é confirmada.
- Se um dos K estava fora do ar, a cópia dele aparece mais tarde, é descartada como duplicata e é confirmada.
- **Mais simples que o plano original:** não há "recibos de retirada" trocados entre supernós. O custo é baixar o
  mesmo envelope até K vezes, e cada envelope tem no máximo 64 KB.

### 5. Vizinhança que muda
- **Cache:** 10 min por raiz.
- **Histórico da própria caixa:** os K de cada busca ficam salvos no aparelho (`mbx.node.<raiz>.<supernó>`). A
  caixa é buscada nos K atuais **e** nos que foram responsáveis nos últimos **15 dias** (mais que os 14 dias de
  validade de um envelope). Se entrar um supernó mais próximo, o que ficou nos antigos continua sendo buscado até
  vencer.
- **Sem repasse entre supernós,** por enquanto. Um remetente com visão desatualizada da rede pode depositar num
  supernó que o dono não considera responsável e que nunca entrou no histórico dele. Numa rede pequena, a busca
  Kademlia converge e isso não acontece. Ver "Riscos".

### 6. Pacotes de chaves (iniciar conversa com quem está offline)
- O dono publica um **lote próprio** em cada um dos K, conferindo `keys.count` em cada um.
- Cada lote tem prekeys de uso único **diferentes**, então nenhuma prekey é entregue duas vezes por supernós
  diferentes.
- O remetente pede `keys.get` ao primeiro dos K que tiver. A verificação do pacote (cartão + assinatura do aparelho)
  continua a do ADR 0016.

### 7. Cartão mais recente
O app usa o registro `card` da rede (`H("card:" + raiz)`, publicado junto com o perfil, ADR 0021) em vez de
`card.get` no supernó fixo.

### 8. Configuração
- **`app.json → expo.extra.supernode`:** passa a ser só `{ seeds: [...] }`, a lista de por onde entrar na rede.
  `onion` (formato antigo) ainda é aceito, como mais uma semente. `registryKey` deixa de existir.
- **`npm run create-supernode`:** sempre só acrescenta o supernó às sementes. `--principal` é aceito e ignorado, com
  aviso, e um `app.json` no formato antigo é convertido.
- **Backup de contatos:** só pela rede (`netBackupPut/Get`). Ele já ia para lá desde a 5.0b.
- **No supernó:** `backup.put/get` e `card.get` ficam só para APKs antigos.

## Compatibilidade
- **APK antigo (supernó fixo) ↔ APK novo:**
  - O antigo deposita e busca só no supernó fixo dele. O novo deposita nos K da rede.
  - Enquanto o supernó fixo antigo estiver entre os K do destinatário, os dois se entendem. Numa rede de até 3
    supernós, todos são K de todo mundo.
  - Fora disso, a mensagem fica na fila de saída e é entregue direto quando os dois estiverem online (ADR 0017).
  - **Recomendação:** todos atualizam o APK.
- **Mensagens já guardadas no supernó fixo antigo:** o APK novo também busca lá enquanto ele for um dos K.
  Senão, elas vencem em 14 dias.

## O que o supernó vê (sem mudança)
Ele não lê conteúdo. Vê quem deposita para quem, quando, quantas mensagens e o tamanho (com padding). Agora isso
fica espalhado pelos K de cada destinatário, em vez de concentrado num supernó só.

## Riscos
- **Sybil perto de `H("mbox:" + vítima)`:** quem controlar os K de alguém pode **reter** mensagens offline dela, mas
  nunca lê-las nem forjá-las (Signal + verificação do cartão). Mitigações:
  - caixas em amigos (ADR 0018);
  - entrega direta quando os dois estão online.

  É o mesmo risco dos posts (ADR 0020).
- **Visões diferentes da rede** (item 5): mitigação futura é o supernó repassar envelopes de caixas pelas quais
  deixou de responder, como já faz com registros.
- **Prekeys "presas"** em supernós que saíram dos K: ficam lá sem uso. O custo é só espaço, e o lote de cada
  supernó é limitado a 100.

## Consequências
- **App, nativo:**
  - `SupernodeLink` fala com qualquer supernó (`Node(onion, raiz, nome)`);
  - `MailboxNodes` calcula os K e guarda o histórico;
  - `MailboxService` deposita, busca e publica chaves nos K;
  - sai `setSupernode`;
  - testes em `MailboxNodesTest`.
- **App, JS:** `supernode.ts` só lê as sementes. `contactSync` usa só a rede (backup e cartão).
- **Supernó:** nenhuma mudança de protocolo. O banner de início e o `create-supernode` falam só de sementes.
