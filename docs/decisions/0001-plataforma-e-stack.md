# 0001 — Plataforma e stack do app

**Status:** aceita · 2026-11-23

## Contexto
O proprietário desenvolve apenas para Android no momento (iOS no futuro). A preferência é React Native +
TypeScript. O nó (Tor, Onion Service, servidor local, mailbox) precisa continuar rodando com o app em segundo
plano, e o Android suspende o runtime JavaScript nessa situação.

## Decisão
- **App:** Expo (SDK 58) + React Native + TypeScript, Expo Router para navegação.
- **Núcleo do nó:** Kotlin, como módulo Expo local em `app/modules/onyx-tor`. Toda lógica que precisa rodar em
  segundo plano (Tor, servidor WebSocket, mailbox, e depois cripto/protocolo) vive aqui.
- **Interface JS ↔ nativo:** funções assíncronas + eventos (`onStatus`, `onMessage`, `onDelivery`, `onPeer`, `onLog`).
- **Desenvolvimento sem cabo:** *development build* (APK com `expo-dev-client`) gerado pelo EAS Build e
  instalado via link/QR code. Depois disso, mudanças de JS/TS chegam pelo QR do `expo start` via Wi-Fi.
  **Expo Go não serve** (não carrega módulos nativos customizados). Mudanças em Kotlin exigem novo APK.

## Alternativas
- Tudo em Kotlin/Compose: mais simples para segundo plano, mas perde a preferência por RN/TS.
- Node.js embutido no celular (nodejs-mobile): pesado e frágil; descartado.
- Núcleo em Rust compartilhado (uniffi): bom para iOS no futuro, mas eleva muito a complexidade agora.

## Consequências
- O protocolo existe em Kotlin (celular) e TypeScript (supernó, ver 0004). Ambos devem seguir a mesma
  especificação de protocolo com **vetores de teste compartilhados** (`protocol/` — a criar na Fase 1).
- iOS exigirá reimplementar o núcleo nativo em Swift (ou migrar para Kotlin Multiplatform).
