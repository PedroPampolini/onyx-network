# 0011 — Identidade e conexão autenticada (Fase 1)

**Status:** aceita · 2026-11-23 · detalha [0003](0003-identidade-e-usernames.md) e [0009](0009-recuperacao-e-dispositivos.md)

## Chaves
| Chave | Origem | Onde fica | Para quê |
|---|---|---|---|
| **Raiz** (Ed25519) | Frase BIP-39 de 24 palavras **em português** → semente (PBKDF2-HMAC-SHA512) → chave mestra SLIP-0010 | No aparelho, cifrada por chave do Android Keystore (`KeyVault`) | Identifica a pessoa; assina cartões |
| **Aparelho** (Ed25519) | Aleatória, nova a cada criação/restauração | Idem | Prova de identidade no handshake |
| **Onion Service** (ED25519-V3) | Gerada pelo Tor | Idem | Endereço `.onion` do aparelho |

**Decisão:** a chave raiz fica no aparelho (cifrada) para emitir cartões sem pedir a frase a cada vez.
Alternativa mais rígida (raiz só no papel, aparelho com certificado de longa duração) fica para quando houver
múltiplos aparelhos (Fase 3+).

Se o app fechar depois de mostrar a frase e antes da confirmação, a identidade incompleta é descartada na próxima
abertura (não dá para mostrar a frase de novo).

## Cartão de identidade
`onyx1:` + base64url(JSON `{v, root, device, onion, name, ts, sig}`), assinado pela raiz sobre
`onyx-card-v1|root|device|onion|b64(name)|ts`. Trocado por QR code ou texto. O app só salva um contato depois de
verificar a assinatura. Impressão digital exibida = primeiros 16 caracteres da raiz, para conferir pessoalmente.

## Handshake (autenticação mútua)
```
I → R  hello   {card_I, nonce_I}
R → I  welcome {card_R, nonce_R, sig_devR("onyx-hs-v1|resp|nI|nR|onionR|onionI")}
I → R  auth    {sig_devI("onyx-hs-v1|init|nI|nR|onionR|onionI")}
```
- Nonces de 32 bytes novos a cada conexão (anti-replay); os dois `.onion` na transcrição impedem relay.
- I exige que `card_R.root` seja o contato esperado e `card_R.onion` o endereço discado.
- Depois de autenticada, a sessão é **bidirecional**: a resposta volta pela mesma conexão, sem abrir um segundo
  circuito (na Fase 0, Redmi → S24+ levava até 109 s só para abrir o circuito de volta).
- Desafio-resposta com assinaturas é construção padrão, não algoritmo novo — mas **o protocolo deve passar por
  revisão** antes de produção. E2EE (libsignal) entra na Fase 2.

## Rede
- Timeout de conexão 45 s, até 3 tentativas (2 s, 5 s de espera). Falha final → `onSendFailed`, a mensagem fica
  marcada como "falhou" e pode ser reenviada com um toque.
- Duplicatas descartadas pelo id da mensagem (ack é reenviado).
- **Entrega confiável (2026-11-24):** cada envio lembra por qual conexão saiu e volta para a fila se *aquela*
  conexão fechar (antes, mensagens em trânsito se perdiam quando os dois lados discavam ao mesmo tempo e uma conexão
  substituía a outra). Sem ack em 25 s, a mensagem é recifrada e reenviada (até 5 vezes; o destino descarta duplicatas
  pelo id). O pedido de bundle Signal é repetido sozinho enquanto houver mensagens esperando.

## Testes
`app/modules/onyx-tor/android/src/test` — vetores oficiais RFC 8032 (Ed25519), SLIP-0010, BIP-39 (TREZOR), cartão
adulterado e transcrições do handshake. Rodar: `npx expo prebuild -p android` e depois
`cd android && ./gradlew :onyx-tor:testDebugUnitTest`.
