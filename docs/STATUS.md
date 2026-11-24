# Status do projeto — onde paramos

**Última atualização:** 2026-11-23 · **Branch:** `fase-2` · **Próxima fase:** 3 (username e descoberta)

## Resumo
O Onyx já é um mensageiro funcional entre dois Androids reais, sem servidor:
cada celular roda Tor + um Onion Service próprio, as pessoas têm identidade criptográfica (frase de 24 palavras),
se adicionam por QR code, se autenticam mutuamente e conversam com **criptografia ponta a ponta (libsignal)**,
com histórico salvo em banco **cifrado (SQLCipher)**. Testado num Galaxy S24+ e num Redmi Note 8 Pro.

## Fases

| Fase | Conteúdo | Estado |
|---|---|---|
| 0 — Viabilidade | Tor embutido, Onion Service, WebSocket entre 2 aparelhos | ✅ concluída · [fase-0.md](fase-0.md) |
| 1 — Identidade e conexão | Frase BIP-39 → chave raiz, cartão assinado (QR), handshake mútuo, contatos, pedidos de mensagem | ✅ concluída · [fase-1.md](fase-1.md) |
| 2 — Mensageria direta | Histórico cifrado (SQLCipher), E2EE libsignal, estados de entrega, reenvio | ✅ concluída · [fase-2.md](fase-2.md) |
| 3 — Username e descoberta | Supernó TypeScript, cartório de `@username`, log de transparência, busca | ⏭️ próxima · [roadmap.md](roadmap.md#fase-3) |
| 4 — Mensagens offline | Mailboxes, execução em 2º plano | planejada · [roadmap.md](roadmap.md#fase-4) |
| 5 — Rede social | Perfis, seguidores, feed, posts públicos/privados | planejada · [roadmap.md](roadmap.md#fase-5) |

## Commits
| Commit | Branch | Conteúdo |
|---|---|---|
| `4a7f982` | `fase-1` | Fases 0 e 1 |
| `d066ba7` | `fase-2` | Fase 2a — histórico cifrado |
| (este) | `fase-2` | Fase 2b — E2EE libsignal + status/roadmap |

`master` só tem o commit inicial. Sugestão: quando quiser, fazer merge de `fase-2` em `master` (ou abrir PR).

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
    lab.tsx                           Diagnóstico do nó (log)
    design-system.tsx                 Catálogo vivo do design system
  src/design-system/                  Obsidian: tokens, temas claro/escuro, componentes
  src/features/                       identity, contacts, messages, node, storage (banco cifrado)
  modules/onyx-tor/                   Módulo nativo Kotlin
    android/src/main/java/app/onyx/tor/
      OnyxNode.kt                     Orquestra Tor, Onion Service, identidade, E2EE
      PeerLink.kt                     Protocolo de rede (handshake, bundle, msg/ack/nack)
      KeyVault.kt                     Segredos cifrados pelo Android Keystore
      identity/                       BIP-39, Ed25519, cartão, handshake
      e2ee/                           libsignal: SignalStore, E2ee, padding
    android/src/test/                 21 testes (vetores oficiais + E2EE)
docs/                                 Este status, roadmap, fases, ADRs, design system, desenvolvimento
../Onyx-Backend/                      Supernó (vazio — começa na Fase 3)
```

## Decisões
Todas em [decisions/](decisions/README.md) (ADRs 0001–0014). As respostas do proprietário às "decisões em aberto"
da especificação estão nesses ADRs.

## Pendências técnicas conhecidas
Não bloqueiam, mas precisam ser tratadas antes de produção:
- **Revisão de segurança externa** do handshake (ADR 0011) e da integração libsignal (ADR 0013).
- **Rotação** da signed prekey e da Kyber prekey (hoje fixas, id 1).
- **Execução em segundo plano** (Foreground Service) — o nó só vive com o app aberto (ADR 0007).
- **Fila durável nativa** de mensagens recebidas (hoje o banco é escrito pela camada JS).
- **Backup cifrado** de contatos/histórico para trocar de celular (ADR 0009) — hoje restaurar a frase recupera só a
  identidade.
- **Multiaparelho** (endereço Signal fixo no aparelho 1).
- **Lint** (`expo lint`) não configurado.
- Atualizar `tor-android` para a série 0.4.9 quando o toolchain do Expo suportar compileSdk 37.x (ADR 0002).
- Nome do módulo nativo (`onyx-tor`) hoje cobre mais que Tor — renomear para `onyx-node` em algum momento.

## Medições registradas
- Bootstrap do Tor: ~5–30 s; conexão a `.onion`: 8–15 s (S24+); antes da Fase 1, Redmi → S24+ chegou a 109 s.
- Mensagens após a conexão: < 0,8 s.
- Detalhes em [fase-0.md](fase-0.md#resultados).

## Para retomar
1. Ler [desenvolvimento.md](desenvolvimento.md) (como rodar, builds, testes).
2. Começar a Fase 3 pelo supernó: [roadmap.md](roadmap.md#fase-3) e [ADR 0014](decisions/0014-supernode-dev-local.md).
