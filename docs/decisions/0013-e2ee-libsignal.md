# 0013 — Criptografia ponta a ponta com libsignal

**Status:** aceita · 2026-11-23 · implementa [0005](0005-criptografia-e-licenca.md)

## Biblioteca
- `org.signal:libsignal-android:0.108.5` (traz `libsignal-client`), AGPL-3.0. Repositório
  `https://build-artifacts.signal.org/libraries/maven/`, configurado por `expo-build-properties`
  (`extraMavenRepos`).
- Protocolo: **PQXDH** (X25519 + Kyber-1024) para iniciar a sessão + **Double Ratchet**.
- O README da libsignal diz que o uso fora do Signal "não é suportado" e que a API muda sem aviso:
  versão **fixada** e comportamento coberto por testes (`E2eeTest`).

## Consequências de build
- **minSdk 26** (Android 8.0): a libsignal usa `java.time`.
- **Core library desugaring** no `:app` (exigido pelo AAR da libsignal): config plugin local
  `app/plugins/withCoreLibraryDesugaring.js` (`desugar_jdk_libs:2.1.5`), pois o `expo-build-properties` não tem
  essa opção.
- **ABIs:** só `arm64-v8a` e `armeabi-v7a` (`buildArchs`). Cada `libsignal_jni.so` tem ~130 MB antes do strip;
  excluímos os binários de desktop (`.dylib`, `.dll`, `.so` de x86_64 Linux) e `libsignal_jni_testing.so`.
- Bytecode Java 21: o app compila normalmente (D8); os **testes JVM** precisam de JDK 21+
  (`JAVA_HOME=<jdk21> ./gradlew :onyx-tor:testDebugUnitTest`).

## Desenho
- Cada aparelho tem identidade Signal própria (`IdentityKeyPair`), registrationId, signed prekey (id 1),
  Kyber prekey de último recurso (id 1) e um lote de 50 prekeys de uso único (reposto abaixo de 20).
- Endereço Signal de um contato = (chave raiz Onyx, aparelho 1). Multiaparelho: fase futura.
- **Distribuição do bundle:** dentro da sessão já autenticada pelo handshake (ADR 0011):
  `bundle-req` → `bundle {b, idsig}`. `idsig` = assinatura da **chave de aparelho** (provada no handshake) sobre
  `onyx-signal-id-v1|<chave de identidade Signal>`; o receptor rejeita bundle sem essa assinatura.
  Quem recebe a primeira mensagem (PreKey) confia na identidade Signal porque ela chega pelo canal autenticado.
- **Mensagem:** `{t:"msg", id, ty, ct}`; conteúdo `{text, ts}` com padding ISO 7816-4 em blocos de 160 bytes.
  Ack/nack continuam em claro (metadado mínimo, dentro do Tor).
- **Falha ao decifrar:** o destino responde `nack`; o remetente apaga a sessão, pede bundle novo e reenvia **uma**
  vez. Se falhar de novo, a mensagem vira "falhou".
- **Confiança:** TOFU. Troca da identidade Signal de um contato é aceita, mas gera alerta na conversa com o
  **número de segurança** (60 dígitos, `NumericFingerprintGenerator`, idêntico nos dois aparelhos).
- **Estado persistido** (sessões, prekeys, identidades) em `KeyVault("onyx_signal")`: cada registro cifrado com
  AES-GCM por chave do Android Keystore. Apagar a identidade apaga esse estado.
- Todas as operações Signal rodam numa única thread (`onyx-crypto`), em ordem.

## Pendências conhecidas
- Rotação periódica da signed prekey e da Kyber prekey.
- Bundles publicados em mailbox para iniciar conversa offline (Fase 4).
- Revisão de segurança externa antes de produção.
