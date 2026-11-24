# Onyx

Rede social descentralizada sobre Tor. Cada pessoa tem uma identidade criptográfica própria e roda um Onion Service
no próprio celular; um supernó opcional acelera busca, feed e entrega offline, mas o app funciona sem ele.

- Visão e requisitos: [especificacao_rede_social_descentralizada_tor.md](especificacao_rede_social_descentralizada_tor.md)
- Decisões de arquitetura: [docs/decisions/](docs/decisions/README.md)
- **Onde paramos / status:** [docs/STATUS.md](docs/STATUS.md) · Próximos passos: [docs/roadmap.md](docs/roadmap.md)
- Fases concluídas: [0](docs/fase-0.md) · [1](docs/fase-1.md) · [2](docs/fase-2.md)
- Como desenvolver, buildar e testar: [docs/desenvolvimento.md](docs/desenvolvimento.md)
- Design system: [docs/design-system.md](docs/design-system.md)

## Estrutura

```
app/                      App Android (Expo SDK 58 + React Native + TypeScript)
  src/app/                Rotas (Expo Router)
  src/design-system/      Design system Obsidian (tokens, temas, componentes)
  src/features/           Lógica por funcionalidade (node, …)
  modules/onyx-tor/       Módulo nativo Kotlin: Tor + Onion Service + WebSocket
docs/                     Decisões, fases, design system
../Onyx-Backend/          Supernó opcional em TypeScript (a partir da Fase 3)
```

## Desenvolvimento

```bash
cd app
npm install
npm run typecheck
npm start            # servidor do dev client (requer o APK de desenvolvimento instalado)
```

O app **não roda no Expo Go** (usa módulo nativo). Veja [docs/fase-0.md](docs/fase-0.md) para gerar e instalar o
APK de desenvolvimento via EAS sem cabo.

## Licença
[AGPL-3.0-or-later](LICENSE).
