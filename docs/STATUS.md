# Status do projeto — onde paramos

**Última atualização:** 2026-11-26 · **Branch:** `fase-4` (4b sem commit) · **Fase atual:** 4 (mensagens offline e segundo plano)

## Resumo
O Onyx já é um mensageiro funcional entre dois Androids reais, sem servidor:
cada celular roda Tor + um Onion Service próprio, as pessoas têm identidade criptográfica (frase de 24 palavras),
se adicionam por QR code, se autenticam mutuamente e conversam com **criptografia ponta a ponta (libsignal)**,
com histórico salvo em banco **cifrado (SQLCipher)**. Pessoas também se acham por **`@username`** (único, permanente,
verificado por um cartório com log de transparência) através de um **supernó opcional** em TypeScript que roda no PC;
sem ele, QR code e conversas continuam funcionando. Testado num Galaxy S24+ e num Redmi Note 8 Pro.

## Fases

| Fase | Conteúdo | Estado |
|---|---|---|
| 0 — Viabilidade | Tor embutido, Onion Service, WebSocket entre 2 aparelhos | ✅ concluída · [fase-0.md](fase-0.md) |
| 1 — Identidade e conexão | Frase BIP-39 → chave raiz, cartão assinado (QR), handshake mútuo, contatos, pedidos de mensagem | ✅ concluída · [fase-1.md](fase-1.md) |
| 2 — Mensageria direta | Histórico cifrado (SQLCipher), E2EE libsignal, estados de entrega, reenvio | ✅ concluída · [fase-2.md](fase-2.md) |
| 3 — Username e descoberta | Supernó TypeScript, cartório de `@username`, log de transparência, busca com cache, remover/bloquear contatos | ✅ concluída · [fase-3.md](fase-3.md) (restauração do @ pela frase ainda não testada) |
| 4 — Mensagens offline | Mailboxes, execução em 2º plano | 🛠️ 4a (supernó como mailbox) e filas duráveis concluídas; 4b (amigos como mailbox) implementada, aguardando teste · [fase-4.md](fase-4.md) |
| 5 — Rede social | Perfis, seguidores, feed, posts públicos/privados | planejada · [roadmap.md](roadmap.md#fase-5) |
| 6 — Conta portátil | Backup cifrado, vários aparelhos por conta | planejada · [roadmap.md](roadmap.md#fase-6--conta-portátil) |
| 7 — Supernó em produção | Docker, VPS, busca indexada, camada de armazenamento | planejada |
| 8 — Segurança para lançamento | Revisão externa, rotação de chaves, antiabuso, modelo de ameaça | planejada |
| 9 — Publicação | Play Store / F-Droid, build de release | planejada |

## Commits
| Commit | Branch | Conteúdo |
|---|---|---|
| `4a7f982` | `fase-1` | Fases 0 e 1 |
| `d066ba7` | `fase-2` | Fase 2a — histórico cifrado |
| `cace456` | `fase-2` | Fase 2b — E2EE libsignal + status/roadmap |
| `1d58b2b` | `fase-3` | Fase 3 — username, cartório, busca, entrega confiável |
| `819a6a3` | `fase-4` | Fase 4a — supernó como mailbox |
| `7318315` | `fase-4` | Fase 4 — filas duráveis |

Supernó: pasta `supernode/` deste repositório (até 2026-12-03 era o repositório separado `Onyx-Backend`).
`master` do app só tem o commit inicial. Sugestão: quando quiser, fazer merge de `fase-3` em `master` (ou abrir PR).

## O que existe no código
```
app/                                  App Android (Expo SDK 58, React Native 0.88, TypeScript)
  app.json                            Config + plugins (SQLCipher, câmera, build-properties, desugaring)
  plugins/withCoreLibraryDesugaring.js  Plugin local exigido pela libsignal
  src/app/                            Telas (Expo Router)
    onboarding/                       Criar / restaurar identidade
    (tabs)/                           Feed (prévia), Buscar, Publicar, Conversas, Perfil
    chat/[root].tsx                   Conversa (E2EE, número de segurança, pedidos)
    card.tsx, contacts/add.tsx        Meu cartão (QR) / adicionar contato
    contacts/blocked.tsx, username.tsx  Bloqueados / escolher @username
    mailbox.tsx                       Mailbox de amigos (guardar / usar amigos)
    lab.tsx                           Diagnóstico do nó (log)
    design-system.tsx                 Catálogo vivo do design system
  src/design-system/                  Obsidian: tokens, temas claro/escuro, componentes
  src/features/                       identity, contacts, messages, node, storage (banco cifrado), supernode (RPC, cache)
  modules/onyx-tor/                   Módulo nativo Kotlin
    android/src/main/java/app/onyx/tor/
      OnyxNode.kt                     Orquestra Tor, Onion Service, identidade, E2EE
      PeerLink.kt                     Protocolo de rede (handshake, bundle, msg/ack/nack, entrega confiável)
      Mailbox.kt, MailboxEnvelope.kt  Supernó como mailbox (RPC nativo, depósito, busca, recibos, chaves)
      Outbox.kt                       Filas duráveis (saída com novas tentativas, entrada até gravar)
      MailboxHost.kt                  Caixas guardadas para amigos + servidor do 2º .onion (sem handshake)
      ContactMailboxes.kt             Pedido/concessão/lista de mailbox, selo por amigo, cliente anônimo
      KeyVault.kt                     Segredos cifrados pelo Android Keystore
      identity/                       BIP-39, Ed25519, cartão, handshake, certificado de @ e log (Merkle)
      e2ee/                           libsignal: SignalStore, E2ee, padding
    android/src/test/                 69 testes (vetores oficiais, E2EE, interoperabilidade com o supernó, mailbox, filas, mailbox de amigos, .onion derivado, backup, rede de supernós, tag/perfil, log/feed, interações)
docs/                                 Este status, roadmap, fases, ADRs, design system, desenvolvimento
protocol/test-vectors/v1.json         Vetores do protocolo (gerados pelo supernó, conferidos pelo Kotlin)
supernode/                      Supernó Node/TS (git próprio): Tor, handshake, cartório, log — ver README de lá
```

## Decisões
Todas em [decisions/](decisions/README.md) (ADRs 0001–0022). As respostas do proprietário às "decisões em aberto"
da especificação estão nesses ADRs.

## Pendências técnicas conhecidas
Não bloqueiam, mas precisam ser tratadas antes de produção:
- **Revisão de segurança externa** do handshake (ADR 0011) e da integração libsignal (ADR 0013).
- **Rotação** da signed prekey e da Kyber prekey (hoje fixas, id 1).
- **Execução em segundo plano** (Foreground Service) — adiada por decisão do proprietário; o nó só vive com o app
  aberto (ADR 0007, 0017).
- **Backup das conversas** (ADR 0019 cobre só contatos) e réplica do backup em vários supernós.
- **Multiaparelho** (endereço Signal fixo no aparelho 1).
- **Lint** (`expo lint`) não configurado.
- **Busca de usuários indexada** no supernó (hoje só nome exato) — ver roadmap.
- **Mailbox distribuída** (nos K supernós mais próximos) — o que falta está em
  [fase-5.md](fase-5.md#pendência-mailbox-distribuída-não-fazer-agora).
- **Supernó distribuído:** camada de armazenamento, líder/réplicas, Merkle persistente, modelo de vários cartórios —
  ver [roadmap.md](roadmap.md#supernó-distribuído-o-que-falta-no-backend-análise-de-2026-11-24).
- **Fofoca de tree heads** entre aparelhos; **antiabuso** no registro de `@` (prova de trabalho); **Docker** do supernó.
- **Ferramentas de dev** para liberar um `@` específico (hoje: zerar o cartório — skill `limpar-ambiente-dev`).
- Testar a recuperação do `@username` ao restaurar a frase.
- Atualizar `tor-android` para a série 0.4.9 quando o toolchain do Expo suportar compileSdk 37.x (ADR 0002).
- Nome do módulo nativo (`onyx-tor`) hoje cobre mais que Tor — renomear para `onyx-node` em algum momento.
- Mailbox de amigos (ADR 0018): rotação do `.onion` de mailbox e do token de depósito; preferir anfitriões
  sempre ativos (depende do Foreground Service).

## Medições registradas
- Bootstrap do Tor: ~5–30 s; conexão a `.onion`: 8–15 s (S24+); antes da Fase 1, Redmi → S24+ chegou a 109 s.
- Mensagens após a conexão: < 0,8 s.
- Detalhes em [fase-0.md](fase-0.md#resultados).

## Para retomar
0. **Testes pendentes nos celulares:** [testes-pendentes.md](testes-pendentes.md).
1. Ler [desenvolvimento.md](desenvolvimento.md) (como rodar, builds, testes) — para limpar o ambiente, skill
   `limpar-ambiente-dev`.
2. Subir o supernó quando for usar username/busca: `cd supernode && npm start`.
3. **Fase 5** (branch `fase-5`): 5.0, 5.0b, 5.0c, 5a, 5b, 5c, 5d e 5e implementadas, aguardando o teste nos celulares
   (APK novo + [testes-pendentes.md](testes-pendentes.md), que também cobre 4b e 4d). Plano e o que falta em
   [fase-5.md](fase-5.md): 5f (imagens em posts, opcional), calibrar a tag no Redmi, decidir o `net.info`, mailbox
   distribuída (pendência).
