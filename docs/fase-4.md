# Fase 4 — Mensagens offline e segundo plano

| Etapa | Conteúdo | Estado |
|---|---|---|
| 4a | Supernó como mailbox; iniciar conversa com quem está offline; recibos de entrega | ✅ testada — [ADR 0016](decisions/0016-mailbox-supernode.md) |
| 4c | Filas duráveis: saída com novas tentativas automáticas, entrada até gravar | ✅ testada — [ADR 0017](decisions/0017-filas-duraveis.md) |
| 4b | Contatos aceitos como mailbox (ligado por padrão, recíproco, .onion separado, tokens de depósito, selo por amigo) | 🛠️ implementada, aguardando teste — [ADR 0018](decisions/0018-contatos-como-mailbox.md) |
| 4d | Restaurar a frase: mesmo `.onion` (derivado), contatos do backup cifrado no supernó, cartão novo de contato pelo supernó | 🛠️ implementada, aguardando teste — [ADR 0019](decisions/0019-restauracao-endereco-e-backup.md) |
| — | Nó sempre ativo (Foreground Service) | adiado por decisão do proprietário |

## 4a — o que entrou
**Supernó:** `mbox.put/fetch/ack`, `keys.put/get/count`, limpeza de vencidos a cada hora, limites por destinatário e
remetente. 25 testes (`npm test`).

**App (nativo):** `SupernodeLink` (RPC nativo com o supernó), `MailboxService` (depósito, busca a cada 60 s, recibos,
publicação de chaves), envelope com verificação de remetente (`MailboxEnvelope`), prekeys reservadas para os pacotes
publicados, mailbox usada automaticamente quando a conexão direta falha (ou falhou nos últimos 3 min).
32 testes Kotlin (6 novos de mailbox).

**App (UI):** estado **"guardada para entrega · no supernó"**; vira **"entregue"** quando chega o recibo; busca a caixa
ao voltar para o app.

## Roteiro de teste (4a)
1. **Reinicie o supernó** (`Ctrl+C` e `npm start`) — ele ganhou as operações de mailbox.
2. Instale o APK novo nos dois aparelhos e abra os dois (o app publica pacotes de chaves no supernó ~10 s depois de
   ficar pronto; veja no Diagnóstico: "25 pacote(s) de chaves publicados no supernó").
3. **Offline com conversa existente:** feche o app no aparelho B (tire dos recentes). Em A, mande 3 mensagens para B.
   Esperado: depois de algumas tentativas, "guardada para entrega · no supernó". Abra B: as mensagens chegam em até
   ~1 min (ou na hora, ao abrir). Em A, em até ~1 min, viram "entregue".
4. Mande mais uma de A com B ainda fechado: deve ir direto para o supernó (sem esperar as tentativas).
5. **Conversa nova com alguém offline:** remova o contato nos dois aparelhos (lixeira), feche B, e em A adicione B pela
   busca `@` (ou QR) e mande uma mensagem. Abra B: chega como **pedido de mensagem**, com nome/`@` verificados.
6. **Supernó desligado:** com B fechado e o supernó parado, a mensagem de A deve terminar em "falhou" (toque para
   reenviar depois).

## Roteiro de teste (fila de saída — 4c)
1. Instale o APK novo nos dois aparelhos (nativo mudou).
2. **Supernó fora do ar + destino offline:** pare o supernó, feche o app em B, mande 2 mensagens de A.
   Esperado: "na fila · nova tentativa automática" (não "falhou").
3. Suba o supernó de novo (`npm start`). Em até ~2 min (ou na hora, quando a conexão com o supernó abrir), as
   mensagens de A viram "guardada para entrega · no supernó". Abra B: chegam; em A viram "entregue".
4. **Fila sobrevive ao fechar:** repita o passo 2, feche e reabra o app em A: as mensagens continuam "na fila"
   e saem quando o supernó voltar.
5. **Destino volta direto:** com o supernó parado e B fechado, mande de A; abra B — quando B conectar em A, a fila
   entrega direto (sem supernó).

## 4b — o que entrou
**App (nativo):**
- `MailboxHost` + `MailboxHostServer`: caixas guardadas (arquivos), tokens com hash, cotas e validade, e o servidor
  atrás do 2º `.onion`, sem handshake.
- `ContactMailboxes`: pedido, concessão, recusa, lista e encerramento, com mensagens de controle cifradas pela fila
  durável (ids `c-…`, invisíveis na conversa).
- `BlobSeal`: selo AES-GCM com uma chave por amigo.
- `MailboxClient`: conexão anônima ao `.onion` de mailbox.
- `MailboxService`:
  - cifra uma vez e deposita em paralelo no supernó e nas caixas de amigos;
  - busca as caixas de amigos a cada 3 min;
  - envia recibos por qualquer mailbox do remetente.

47 testes Kotlin, 12 novos (`MailboxHostTest`, `ContactMailboxesTest`). Supernó sem mudanças.

**App (UI):**
- Perfil → **Mailbox de amigos**, com dois interruptores e a escolha de 1 a 5 caixas.
- Estado da caixa em cada amigo e do que este aparelho guarda.
- Na conversa, "guardada" mostra onde a mensagem ficou, ex.: **"no supernó + 1 amigo"** ou **"em 2 amigos"**.

## Roteiro de teste (4d — restaurar)
Precisa do supernó novo rodando (`card.get`, `backup.*`).
1. Instale o APK novo nos dois aparelhos. Na primeira abertura, o `.onion` de cada um muda uma vez (passa a ser
   derivado da frase).
2. Com os dois online, mande uma mensagem de cada lado. Assim cada um aprende o endereço novo do outro e o backup
   é gravado (diagnóstico: sem erro de "backup").
3. Em A: anote a frase, apague o app (ou Configurações → Limpar armazenamento), reinstale e restaure.
4. Esperado em A, em até ~1 min depois de "pronto": o diagnóstico mostra "backup: N contato(s) restaurado(s)" e
   os contatos aparecem. As conversas não voltam.
5. Em B, mande uma mensagem para A. Ela deve chegar: o endereço de A é o mesmo de antes.
6. Em A, mande para B. Em B deve aparecer o aviso de número de segurança alterado (chaves Signal novas).
7. Cartão novo pelo supernó, só se o endereço mudar (ex.: aparelho com versão antiga): com A num endereço novo,
   B manda uma mensagem. Ela vai para a fila, e no diagnóstico de B deve aparecer "endereço atualizado pelo supernó".

## Roteiro de teste (4b)
Para ver a caixa em amigo funcionando de ponta a ponta, são necessários **3 participantes**: dono, anfitrião e
remetente. Com 2 aparelhos dá para testar o pedido/concessão e o painel; o depósito real precisa de um 3º.
1. Instale o APK novo nos dois aparelhos (nativo mudou). Os dois precisam ser **contatos aceitos** um do outro.
2. **Pedido e concessão:** as duas opções já vêm ligadas (Perfil → Mailbox de amigos). Em B deve aparecer
   "Endereço de mailbox publicado" em até ~1 min.
   - Esperado em A, em até ~1 min com os dois online: "Minhas caixas (1/3)", com B listado. Em B: "Guardando para: A".
   - Diagnóstico de A: "mailbox concedida por …". Diagnóstico de B: "caixa de mailbox concedida a …".
3. **Busca:** em A, depois de ~3 min, ou fechando e reabrindo o app, o estado da caixa em B vira **"busca ok"**.
4. **Desativar:**
   - Em B, desligue "Guardar mensagens de amigos". Em A, a caixa some da lista e A pede outra (recusada por B).
   - Em B, "Usar amigos como mailbox" fica desligado e travado (reciprocidade), e a caixa que B tinha em A some.
   - Ligue de novo em B. Depois de 30 min, ou ao desligar e religar "Usar amigos" em A, A recebe uma caixa nova,
     com endereço diferente.
5. **Com um 3º aparelho/identidade (C), quando houver:**
   - C deve ser contato aceito de A e de B.
   - Com A fechado e o **supernó parado**, mande de C para A. Esperado em C: **"guardada · em 1 amigo"**.
   - Abra A: a mensagem chega, e em C vira "entregue".
6. **Regressão:** com o supernó ligado e sem caixas em amigos, tudo continua como na 4a ("no supernó").

## Medir
- Tempo até a mensagem aparecer em B depois de abrir o app.
- Tempo até "entregue" em A.
- 4b: tempo até o `.onion` de mailbox ficar alcançável; duração de um depósito/busca numa caixa de amigo.
