# 0006 — Mensagens offline (mailboxes)

**Status:** aceita · 2026-11-23

## Decisão
- **O destinatário escolhe suas mailboxes** e as publica na declaração de localização (0003):
  1. o supernó (quando existir/online);
  2. até **3 seguidores mútuos** que sejam nós ativos (confiança social reduz Sybil e spam);
  3. o próprio aparelho.
- Remetente tenta entrega direta; se falhar, deposita o envelope **já cifrado (E2EE)** em todas as mailboxes
  alcançáveis da lista (até 3 cópias + supernó).
- **Expiração:** 14 dias. Mailbox apaga ao receber confirmação de entrega assinada pelo destinatário ou ao expirar.
- **Deduplicação** por id da mensagem (UUID) no destinatário; entregas fora de ordem são reordenadas pelo ratchet.
- **Antispam:** só seguidores mútuos depositam direto; desconhecidos vão para "pedidos de mensagem", com limite de
  taxa por remetente e prova de trabalho leve. Mailbox limita tamanho por remetente e total.
- **Incentivo:** reciprocidade (0007), sem token/pagamento.

## Estados exibidos (só o que foi verificado)
`enviando → enviada (saiu do aparelho) → guardada para entrega (N mailboxes confirmaram) → entregue (aparelho do
destinatário recebeu e decifrou) → lida (opcional; o usuário pode desligar)` e `falhou/expirada`.

## Consequência
Se o destinatário e todas as suas mailboxes estiverem offline, a mensagem fica pendente no remetente — e a UI diz isso.
