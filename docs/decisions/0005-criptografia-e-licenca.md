# 0005 — Criptografia ponta a ponta e licença

**Status:** aceita · 2026-11-23

## Decisão
- **Licença do projeto: AGPL-3.0-or-later** (app e supernó). Garante que forks, inclusive servidores rodando como
  serviço, permaneçam abertos.
- **E2EE: libsignal** (X3DH/PQXDH + Double Ratchet; *sender keys* para grupos/posts privados). A licença AGPL da
  libsignal é compatível com a escolha acima. Usada pela camada Kotlin no celular e pelos bindings Node no supernó
  (o supernó só manipula envelopes cifrados, nunca texto claro).
- Assinaturas de identidade/declarações/posts: Ed25519.
- Nada de criptografia caseira.

## Fases
- Fase 0: só o transporte do Tor (cifrado, e o remetente autentica o destino pelo `.onion`). Sem E2EE e o
  destinatário **não** autentica o remetente — a UI do laboratório diz isso explicitamente.
- Fase 1: handshake assinado com a chave de identidade.
- Fase 2: libsignal.
