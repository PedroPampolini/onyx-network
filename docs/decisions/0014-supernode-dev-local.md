# 0014 — Supernó em desenvolvimento: local, sem Docker

**Status:** aceita · 2026-11-23 · complementa [0004](0004-supernode-opcional.md)

## Decisão
- Durante o desenvolvimento, o supernó roda **direto no PC do proprietário** (Windows), sem Docker, para ficar
  mais leve.
- Usa o **Tor já instalado no PC** (não embute Tor). O supernó publica seu Onion Service de uma destas formas:
  1. `torrc` com `HiddenServiceDir` + `HiddenServicePort 80 127.0.0.1:<porta>` (simples, endereço fixo); ou
  2. `ADD_ONION` pela porta de controle (como o app faz), com chave persistida pelo supernó.
  A escolha fica para o início da Fase 3; a lógica do supernó não deve depender dela.
- Node.js + TypeScript em `../Onyx-Backend`, servidor WebSocket só em `127.0.0.1`.

## Consequências
- O supernó só fica online enquanto o PC estiver ligado — exatamente o cenário que o app precisa tolerar.
- Docker Compose + VPS continuam sendo o alvo de produção (ADR 0004); o código deve ficar portável
  (configuração por variáveis de ambiente, sem caminhos fixos do Windows).
