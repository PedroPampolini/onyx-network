# 0002 — Tor embutido e Onion Service

**Status:** aceita · 2026-11-23

## Decisão
- Biblioteca: **`info.guardianproject:tor-android:0.4.8.22`** (Maven Central; tor em C, licença BSD-3).
  - A série 0.4.9.x exige `compileSdk 37` com *minor* ≥ 1 e bytecode Java 24; o SDK 58 do Expo compila com 37.0.
    Reavaliar a atualização quando o toolchain do Expo/RN suportar.
- O app faz *bind* no `TorService`, acompanha o status por `LocalBroadcastManager` (`ACTION_STATUS`) e, quando o
  Tor fica `ON` (primeiro circuito), publica o Onion Service pela porta de controle:
  `ADD_ONION <chave> Port=80,127.0.0.1:<porta local>`.
- A chave do Onion Service (ED25519-V3) é gerada na primeira execução e guardada **cifrada com AES-256-GCM** por uma
  chave do **Android Keystore** (`KeyVault.kt`). Assim o endereço `.onion` é estável entre execuções.
- Atrás do onion roda um servidor WebSocket (Java-WebSocket) ouvindo **só em 127.0.0.1**.
- Saída: cliente WebSocket (OkHttp) via proxy SOCKS do Tor; o hostname `.onion` é resolvido pelo Tor, não localmente.

## Consequências
- O `.onion` identifica **o aparelho**, não a pessoa. A ligação pessoa ↔ aparelho vem da declaração assinada (0003/0009).
- Fase 0: o nó vive enquanto o processo do app vive. Foreground Service entra depois das medições (0007).
- Tor não transporta UDP: sem WebRTC/chamadas diretas.
