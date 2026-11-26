# 0017 — Filas duráveis: saída com novas tentativas e entrada até gravar

**Status:** aceita · 2026-11-26 · complementa [0016](0016-mailbox-supernode.md)

## Problema
Na 4a, se o destinatário estava offline **e** o depósito na mailbox falhava (supernó fora do ar), a mensagem virava
"falhou" e dependia de o usuário reenviar. O ponto do proprietário: o difícil é o **envio** — a chance de nenhuma
mailbox estar online **no instante** do envio não é desprezível. Além disso, entre receber uma mensagem e o app
gravá-la no banco havia uma janela em que ela podia se perder.

## Decisão
**Fila de saída nativa** (`DurableQueue` + `OutboxScheduler`, cifrada pelo Keystore em `KeyVault("onyx_queue")`):
- Toda mensagem é gravada na fila **antes** da primeira tentativa (funciona até com o nó ainda subindo).
- Sai da fila só quando: **entregue** (ack direto ou recibo) · **guardada numa mailbox** · **vencida** (14 dias →
  "falhou") · erro definitivo (ex.: falha de cifra).
- Novas tentativas automáticas: a cada **2 min**; e na hora quando a pessoa conecta, quando o supernó volta e quando o
  nó fica pronto. Cada tentativa usa o caminho normal (conexão direta → mailbox).
- Estado na conversa: **"na fila · nova tentativa automática"**. Ao reabrir o app, mensagens que ainda estão na fila
  continuam "na fila" (antes viravam "falhou").
- Idempotente por id: reenvio repetido não duplica (o destino descarta pelo id; `mbox.put` é idempotente).

**Fila de entrada nativa:** mensagem recebida (direta ou da mailbox) é gravada antes de ir para a UI e só sai quando
o JS confirma que gravou no banco (`ackInbound`). Se o app morrer no meio, ela é reentregue na próxima abertura.
O `ack` ao supernó só acontece depois da gravação nativa.

## Fora desta etapa (decisão do proprietário)
**"Nó sempre ativo" (Foreground Service) fica adiado** — "não precisa ser sempre ativo". As novas tentativas rodam
enquanto o app estiver aberto (ou o processo vivo); ao reabrir, a fila continua de onde parou. Ver
[0007](0007-participacao-como-no.md).

## Consequências
- Mensagens para alguém offline com o supernó fora do ar não se perdem: saem sozinhas quando o supernó (ou a pessoa)
  voltar, dentro de 14 dias, desde que o app do remetente seja aberto nesse período.
- Apagar a identidade limpa as filas.
- Testes: `DurableQueueTest` (persistência entre reinícios, troca de .onion, entrada até confirmar).
