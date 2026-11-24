# Fase 2 — Mensageria direta

## Etapa 2a — Histórico persistente e cifrado ✅ implementado (aguardando teste)
Ver [ADR 0012](decisions/0012-historico-cifrado.md).

### Teste
1. Instale o APK novo (o anterior não tem SQLCipher nem `databaseKey`).
2. Os contatos da Fase 1 devem continuar lá (migração automática).
3. Troque mensagens, feche o app de verdade (remova dos recentes) e reabra: histórico e não lidas preservados.
4. Envie uma mensagem com o outro aparelho desligado e feche o app antes de "falhou": ao reabrir ela aparece como
   "falhou · toque para reenviar".
5. Perfil → Apagar identidade: contatos e histórico somem.

## Etapa 2b — Criptografia ponta a ponta (libsignal) — próximo passo
Biblioteca: `org.signal:libsignal-android` + `libsignal-client` **0.108.5** (AGPL-3.0, repositório
`https://build-artifacts.signal.org/libraries/maven/`). Bytecode Java 21, minSdk 23, PQXDH (Kyber obrigatório).
O README da libsignal avisa: "uso fora do Signal não é suportado" e a API pode mudar — fixar versão e cobrir com testes.

Plano:
1. **Chaves Signal por aparelho:** `IdentityKeyPair`, `registrationId`, signed prekey, Kyber prekey de último recurso
   e um lote de prekeys de uso único.
2. **Vínculo com a identidade Onyx:** a chave de identidade Signal entra no cartão (v2), assinada pela chave raiz —
   quem confia no cartão confia na chave Signal. Mudança da chave Signal = alerta de segurança na conversa.
3. **Distribuição de bundles:** dentro da sessão já autenticada pelo handshake, quem não tem sessão pede o bundle
   (`{"t":"bundle-req"}` → `{"t":"bundle", …}`); `SessionBuilder.process(bundle)`. Na Fase 4 o bundle também fica
   nas mailboxes para envio offline.
4. **Mensagens:** `SessionCipher.encrypt` sobre `{text, ts}` com padding em blocos; frame
   `{"t":"msg","id","type":2|3,"ct"}`. O transporte do Tor continua por baixo (defesa em profundidade).
5. **Armazenamento do estado Signal:** store persistente nativo (sessões, prekeys, identidades confiadas) cifrado
   pelo Keystore — implementação das interfaces `SignalProtocolStore` (+ `KyberPreKeyStore`).
6. **Testes:** dois stores em memória trocando mensagens (incluindo fora de ordem, duplicadas, prekey consumida e
   reinício com estado persistido).
7. **UI:** aviso "Criptografia ponta a ponta" e número de segurança para comparar.
