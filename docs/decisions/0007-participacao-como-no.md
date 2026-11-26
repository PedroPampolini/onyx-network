# 0007 — Participação como nó e execução em segundo plano

**Status:** aceita · 2026-11-23

## Decisão
- Ser nó (guardar mensagens de terceiros, servir posts) é **opcional e reversível a qualquer momento**.
- **Reciprocidade:** quem não é nó continua usando o app, mas não pode ser mailbox de amigos; sua própria entrega
  offline depende do supernó e de amigos que sejam nós. (Tornar obrigatório dificultaria a aprovação na Play Store
  e penaliza aparelhos fracos.)
- **Segundo plano:** escolha no onboarding e nas configurações, com o custo explicado:
  - *Só com o app aberto* (padrão até medirmos bateria na Fase 0);
  - *Nó sempre ativo*: Foreground Service com notificação persistente (tipo `specialUse`/`dataSync`, com justificativa
    pronta para a Play Store), opção "só no Wi-Fi" e "só carregando".
- Limites padrão (configuráveis): 200 MB de mailbox, 14 dias de retenção.

## Atualização 2026-11-26
O proprietário decidiu **adiar o "nó sempre ativo"**. No lugar, a Fase 4 trouxe filas duráveis com novas tentativas
automáticas enquanto o app estiver aberto ([0017](0017-filas-duraveis.md)).

## A validar na Fase 0
Consumo de bateria/dados/memória com Tor ligado 1 h, 8 h e 24 h; comportamento sob Doze e restrições do fabricante.
