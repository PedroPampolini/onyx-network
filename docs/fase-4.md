# Fase 4 — Mensagens offline e segundo plano

| Etapa | Conteúdo | Estado |
|---|---|---|
| 4a | Supernó como mailbox; iniciar conversa com quem está offline; recibos de entrega | ✅ testada — [ADR 0016](decisions/0016-mailbox-supernode.md) |
| 4b | Contatos aceitos como mailbox (opt-in) | planejada |
| 4c | Nó sempre ativo (Foreground Service), fila nativa durável, medir bateria | planejada |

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

## Medir
- Tempo até a mensagem aparecer em B depois de abrir o app.
- Tempo até "entregue" em A.
