# Fase 2 — Mensageria direta

## Etapa 2a — Histórico persistente e cifrado ✅ testado
Ver [ADR 0012](decisions/0012-historico-cifrado.md).

### Teste
1. Os contatos da Fase 1 devem continuar lá (migração automática).
2. Troque mensagens, feche o app de verdade (remova dos recentes) e reabra: histórico e não lidas preservados.
3. Envie uma mensagem com o outro aparelho desligado e feche o app antes de "falhou": ao reabrir ela aparece como
   "falhou · toque para reenviar".
4. Perfil → Apagar identidade: contatos e histórico somem.

## Etapa 2b — Criptografia ponta a ponta (libsignal) ✅ testado (2026-11-23, S24+ e Redmi Note 8 Pro)
Ver [ADR 0013](decisions/0013-e2ee-libsignal.md).

### Teste
1. Instale o APK novo **nos dois** aparelhos (minSdk agora é 26; o protocolo de mensagem mudou, então versões
   antigas não conversam com a nova).
2. Abra a conversa e mande a 1ª mensagem: o aviso deve passar por "Negociando criptografia ponta a ponta…" e depois
   "Criptografia ponta a ponta · toque para ver o número de segurança".
3. Toque no aviso nos dois aparelhos: o **número de segurança** (60 dígitos) deve ser **idêntico**.
4. Troque mensagens nos dois sentidos, feche e reabra os apps, continue conversando (sessão persistida).
5. Diagnóstico do nó: o log mostra `e2ee <nome>: negotiating` e depois `ready (sessão criada)`.
6. Troca de chave: em B, Perfil → Apagar identidade → restaurar com a mesma frase; A deve continuar conseguindo
   conversar (nova sessão) e ver o alerta "A chave de criptografia de B mudou".

### Medir
- Tempo extra da 1ª mensagem (troca de bundle) e tamanho do APK novo.
