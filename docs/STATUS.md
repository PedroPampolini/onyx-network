# Status do projeto: onde paramos

**Última atualização:** 2026-12-04 · **Branch:** `main` ([github.com/PedroPampolini/onyx-network](https://github.com/PedroPampolini/onyx-network))
· **Fase atual:** 5 (rede social), implementada e em teste nos celulares

## Resumo
O Onyx já é uma rede social pequena, mas completa, entre Androids reais e sem servidor central:
- cada celular roda Tor e um Onion Service próprio;
- a identidade é uma chave criptográfica gerada de uma frase de 24 palavras;
- as pessoas se acham pelo QR code ou pela busca por `nome#tag`, e conversam com **criptografia ponta a ponta
  (libsignal)**, com histórico em banco **cifrado (SQLCipher)**;
- quem está offline recebe depois, por uma caixa postal num supernó ou num amigo;
- há perfil público, seguir (lista só no celular), posts, feed cronológico, curtidas, respostas e moderação pessoal.

Os supernós (TypeScript, em [`supernode/`](../supernode/)) formam uma rede Kademlia e só guardam dados públicos
assinados ou dados cifrados no celular. Testado num Galaxy S24+ e num Redmi Note 8 Pro.

## Fases

| Fase | Conteúdo | Estado |
|---|---|---|
| 0: Viabilidade | Tor embutido, Onion Service, WebSocket entre 2 aparelhos | ✅ concluída · [fase-0.md](fase-0.md) |
| 1: Identidade e conexão | Frase BIP-39 → chave raiz, cartão assinado (QR), handshake mútuo, contatos, pedidos de mensagem | ✅ concluída · [fase-1.md](fase-1.md) |
| 2: Mensageria direta | Histórico cifrado (SQLCipher), E2EE libsignal, estados de entrega, reenvio | ✅ concluída · [fase-2.md](fase-2.md) |
| 3: Descoberta | Supernó TypeScript, busca, remover/bloquear contatos (o cartório de `@username` foi substituído na Fase 5) | ✅ concluída · [fase-3.md](fase-3.md) |
| 4: Mensagens offline | 4a supernó como mailbox, filas duráveis, 4b amigos como mailbox, 4d restaurar com o mesmo endereço | ✅ 4a; 🧪 4b e 4d aguardando teste com 2 celulares · [fase-4.md](fase-4.md) |
| 5: Rede social | Rede de supernós (Kademlia), backup na rede, `nome#tag`, perfil, seguir, posts, feed, curtidas, respostas, moderação, fila de envio | 🧪 implementada, em teste · [fase-5.md](fase-5.md) |
| 6: Conta portátil | Vários aparelhos por conta | planejada · [roadmap.md](roadmap.md#fase-6--conta-portátil) |
| 7: Supernó em produção | Imagem Docker ✅, `create-supernode` ✅, `/health` ✅, supernó numa VPS, busca indexada | em andamento · [supernode-deploy.md](supernode-deploy.md) |
| 8: Segurança para lançamento | Revisão externa, rotação de chaves, antiabuso, modelo de ameaça | planejada |
| 9: Publicação | APK nas releases do GitHub ✅ (desde a v0.1.0); F-Droid / Play Store depois | em andamento |

## Repositório e entrega
- **Monorepo público** desde 2026-12-03: `app/`, `supernode/` (antes o repositório separado `Onyx-Backend`, trazido
  com o histórico), `protocol/` e `docs/`. As branches `fase-*` antigas ficaram só na máquina do desenvolvedor.
- **`main` protegida:** muda só por pull request, com aprovação do dono e a CI verde.
- **CI (GitHub Actions):**
  - `ci.yml`: tipos, lint e Jest do app; tipos, testes e vetores do protocolo do supernó;
  - `android.yml`: compila o módulo Kotlin e roda os testes dele (quando o nativo muda);
  - `release.yml`: a tag `vX.Y.Z` gera o APK assinado + SHA-256 e publica a release.
- **Releases:** [página de releases](https://github.com/PedroPampolini/onyx-network/releases). A primeira é a
  `v0.1.0` (prerelease). Só o dono cria tags `v*`. Como publicar: [desenvolvimento.md](desenvolvimento.md).
- **O APK da release aponta só para o supernó público do `app.json`.** Enquanto não houver um supernó fora do PC
  de desenvolvimento (pendência 7 da [fase-5.md](fase-5.md#pendências-de-desenvolvimento-levantadas-em-2026-12-02)),
  ele só funciona com esse supernó ligado.

## O que existe no código
```
app/                                  App Android (Expo SDK 58, React Native 0.88, TypeScript)
  app.json, app.config.ts             Config pública + sobreposições locais (supernode.local.json) e da release
  src/app/                            Telas (Expo Router)
    onboarding/                       Criar / restaurar identidade
    (tabs)/                           Início (feed), Buscar, Publicar, Conversas, Perfil
    chat/, post/, u/                  Conversa (E2EE), conversa de um post, perfil público
    profile-edit, following, moderation  Editar perfil, Seguindo, Silenciados e filtros
    card, contacts/, mailbox, lab     Meu cartão (QR), contatos, mailbox de amigos, Diagnóstico
  src/features/
    identity, contacts, messages      Identidade, contatos, conversas
    profile, follows, feed            Perfil e nome#tag, seguir, posts/feed/interações (fila de envio, adiantamento)
    moderation                        Silenciar e filtro de palavras
    net                               Internet do aparelho ("Sem internet") e uso ocioso da rede (adiantamento)
    node, storage, supernode          Estado do nó, banco cifrado, RPC com supernós
  src/design-system/                  Obsidian: tokens, temas, componentes (AppMark, Loading, …)
  __tests__/                          Jest: nomes (vetores do protocolo), fila de envio, moderação, rede
  modules/onyx-tor/                   Módulo nativo Kotlin
    android/src/main/java/app/onyx/tor/
      OnyxNode.kt, OnyxTorModule.kt   Orquestra Tor, Onion Service, identidade, E2EE; ponte com o JS
      PeerLink.kt                     Protocolo entre aparelhos (handshake, bundle, msg/ack/nack)
      Mailbox*.kt, ContactMailboxes.kt, Outbox.kt  Mailbox no supernó e em amigos, filas duráveis
      KeyVault.kt                     Segredos cifrados pelo Android Keystore
      identity/                       BIP-39, Ed25519, cartão, handshake, derivados da raiz
      net/                            Cliente da rede de supernós, registros assinados, tag (prova de trabalho)
      e2ee/                           libsignal
    android/src/test/                 69 testes (vetores oficiais, E2EE, interoperabilidade com o supernó, …)
supernode/                            Supernó Node 22 / TypeScript: Kademlia, registros, mailbox, backup, painel, observador
protocol/test-vectors/v1.json         Vetores do protocolo (gerados pelo supernó, conferidos pelo Kotlin e pelo Jest)
docs/                                 Este status, roadmap, fases, ADRs, design system, marca, desenvolvimento
.github/                              CI, build Android, release, CODEOWNERS
```

## Decisões
Todas em [decisions/](decisions/README.md) (ADRs 0001–0022). As respostas do proprietário às "decisões em aberto"
da especificação estão nesses ADRs.

## Pendências técnicas conhecidas
As do dia a dia (posts antigos, desempenho do feed, órfãos, avisos do lint) estão em
[fase-5.md → Pendências de desenvolvimento](fase-5.md#pendências-de-desenvolvimento-levantadas-em-2026-12-02).
Antes de produção, também:
- **Revisão de segurança externa** do handshake (ADR 0011) e da integração libsignal (ADR 0013).
- **Rotação** da signed prekey e da Kyber prekey (hoje fixas, id 1).
- **Execução em segundo plano** (Foreground Service): adiada por decisão do proprietário; o nó só vive com o app
  aberto (ADR 0007, 0017).
- **Backup das conversas** (o backup cobre contatos e quem eu sigo, não o histórico).
- **Multiaparelho** (endereço Signal fixo no aparelho 1).
- **Mailbox distribuída** (nos K supernós mais próximos):
  [fase-5.md](fase-5.md#pendência-mailbox-distribuída-não-fazer-agora).
- Atualizar `tor-android` para a série 0.4.9 quando o toolchain do Expo suportar compileSdk 37.x (ADR 0002).
- O módulo nativo (`onyx-tor`) hoje cobre mais que Tor: renomear para `onyx-node` em algum momento.
- Mailbox de amigos (ADR 0018): rotação do `.onion` de mailbox e do token de depósito; preferir anfitriões
  sempre ativos (depende do Foreground Service).
- Textos do app e documentação em inglês, com o app em várias línguas (`strings.xml`).

## Medições registradas
- Bootstrap do Tor: ~5–30 s; conexão a `.onion`: 8–15 s (S24+); antes da Fase 1, Redmi → S24+ chegou a 109 s.
- Mensagens após a conexão: < 0,8 s.
- Feed com 2 pessoas seguidas, puxar para atualizar: ~6 s (Redmi, cluster de 6); uma vez 37 s (em investigação).
- Fila de envio sem rede: falha em ~37 s e envia sozinha ~25 s depois que a rede volta.
- Detalhes em [fase-0.md](fase-0.md#resultados) e [testes-pendentes.md](testes-pendentes.md).

## Para retomar
0. **Testes nos celulares:** [testes-pendentes.md](testes-pendentes.md) (tem a ordem sugerida e o link do APK).
1. Ler [desenvolvimento.md](desenvolvimento.md) (como rodar, builds, testes, pipeline, releases). Para limpar o
   ambiente: skill `limpar-ambiente-dev`.
2. Subir o supernó: `cd supernode && npm start`. Cluster local: `npm run cluster -- up 6` e `npm run painel`.
3. Trabalho novo: branch a partir da `main` e pull request.
4. Próximos passos: testar a mailbox na rede ([ADR 0023](decisions/0023-mailbox-na-rede.md), seção 13 dos
   testes), manter pelo menos um supernó sempre ligado (hoje: Raspberry Pi, `npm run create-supernode`) e as
   pendências da [fase-5.md](fase-5.md#pendências-de-desenvolvimento-levantadas-em-2026-12-02).
