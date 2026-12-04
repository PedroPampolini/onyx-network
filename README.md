<p align="center">
  <img src="docs/brand/onyx-icon.svg" width="128" height="128" alt="Ícone do Onyx: uma pedra de ônix lapidada">
</p>

<h1 align="center">Onyx</h1>

<p align="center">
  <b>Uma rede social sem servidor central, sobre o Tor.</b><br>
  Cada celular é um nó da rede. A sua identidade é uma chave que só você tem.
</p>

<p align="center">
  <a href="LICENSE">AGPL-3.0</a> · Android · <a href="docs/STATUS.md">status</a> · <a href="docs/decisions/README.md">decisões de arquitetura</a>
</p>

---

## A ideia

As redes sociais de hoje dependem de uma empresa no meio: ela guarda as suas mensagens, sabe quem você segue, decide o
que aparece no seu feed e pode apagar a sua conta. O Onyx tenta fazer o mesmo que essas redes (perfil, seguir, posts,
curtidas, respostas e conversas privadas) **sem ninguém no meio**.

- **Cada celular roda o próprio Tor e o próprio endereço `.onion`.** As conversas vão direto de um aparelho para o
  outro, sem servidor, e ninguém na rede sabe o IP de ninguém.
- **A sua conta é uma chave criptográfica**, gerada no celular a partir de uma frase de 24 palavras. Não há cadastro,
  e-mail nem telefone. Com a frase, você recupera tudo em outro aparelho.
- **Supernós ajudam, mas não mandam.** Qualquer pessoa pode rodar um supernó (o código está em
  [`supernode/`](supernode/)). Eles formam uma rede (Kademlia) que guarda os perfis, os posts e as mensagens de quem
  está offline. **Nada do que eles guardam é sigiloso:** só dados públicos assinados pelo autor (que eles não
  conseguem falsificar) ou dados cifrados no celular (que eles não conseguem abrir). Um amigo também pode guardar as
  suas mensagens enquanto você está offline.
- **Feed cronológico, sem algoritmo.** Você vê os posts de quem segue, na ordem em que foram escritos. Quem você
  segue fica só no seu celular.
- **Conversas com criptografia ponta a ponta** (libsignal: PQXDH + Double Ratchet) e histórico em banco cifrado
  (SQLCipher).

## Arquitetura da rede

```mermaid
flowchart LR
    subgraph A["Celular da Ana"]
        A1["App (React Native)"] --- A2["Nó nativo (Kotlin)<br/>Tor + Onion Service<br/>chaves, E2EE, banco cifrado"]
    end
    subgraph B["Celular do Bruno"]
        B1["App (React Native)"] --- B2["Nó nativo (Kotlin)<br/>Tor + Onion Service<br/>chaves, E2EE, banco cifrado"]
    end
    subgraph T["Rede Tor"]
        direction TB
        S1(("supernó 1"))
        S2(("supernó 2"))
        S3(("supernó 3"))
        S4(("supernó N"))
        S1 <--> S2
        S2 <--> S3
        S3 <--> S4
        S4 <--> S1
        S1 <--> S3
    end
    A2 <-- "conversa direta (.onion ↔ .onion)<br/>ponta a ponta" --> B2
    A2 -- "publica perfil, nome e posts (assinados)<br/>deixa mensagem cifrada se o Bruno estiver offline" --> T
    B2 -- "busca nomes, lê posts e perfis<br/>pega as mensagens que ficaram guardadas" --> T
```

- **Celular (nó):** o app em React Native cuida das telas; o módulo nativo em Kotlin roda o Tor embutido, publica um
  Onion Service com chave própria e faz toda a criptografia. Nada sai do aparelho sem passar pelo Tor.
- **Supernós:** formam uma tabela distribuída (Kademlia). Cada registro fica nos **K = 3 supernós mais próximos** da
  chave dele, então nenhum supernó é especial e a queda de um não apaga nada. Um supernó novo só entra na rede
  depois de provar que é alcançável pelo próprio `.onion` e passar por uma quarentena.
- **O que circula pela rede de supernós:** registros `{type, author, ts, body, sig}` assinados com Ed25519 pela chave
  do autor. Quem lê confere a assinatura; um supernó desonesto pode no máximo esconder um registro, nunca alterar.

### Uma conversa

```mermaid
sequenceDiagram
    participant A as Ana (celular)
    participant S as Caixa postal do Bruno<br/>(um supernó ou um amigo dele)
    participant B as Bruno (celular)
    A->>B: conecta no .onion do Bruno pelo Tor
    alt Bruno online
        A->>B: mensagem cifrada (Signal) e aguarda o recibo
        B-->>A: recibo de entrega
    else Bruno offline
        A->>S: deixa a mensagem cifrada na caixa do Bruno
        Note over S: guarda só bytes cifrados, com cota e validade
        B->>S: ao voltar, busca a caixa
        S-->>B: mensagem cifrada
        B-->>A: recibo, quando a Ana estiver online
    end
```

### Um post

```mermaid
sequenceDiagram
    participant A as Ana (celular)
    participant S as Supernós
    participant B as Bruno (segue a Ana)
    A->>A: assina a entrada nº N do log dela<br/>(aponta para o hash da entrada N-1)
    A->>S: publica a entrada e a nova cabeça do log
    Note over A: se a rede falhar, fica na fila de envio<br/>e sai sozinho quando a conexão voltar
    B->>S: puxar para atualizar: cabeça do log da Ana
    S-->>B: cabeça + entradas depois da última que o Bruno leu
    B->>B: confere assinaturas e a corrente de hashes<br/>e grava no feed local
```

Cada autor tem um **log encadeado** (cada entrada aponta para o hash da anterior), então um supernó não consegue
esconder um post do meio sem que o leitor perceba. Curtidas e respostas também são entradas no log de quem curtiu ou
respondeu; um índice por post permite achá-las.

## O que já funciona

| Fase | Conteúdo | Estado |
|---|---|---|
| 0 | Tor embutido, Onion Service, conexão entre dois aparelhos | ✅ |
| 1 | Identidade por frase de 24 palavras, cartão por QR code, handshake autenticado | ✅ |
| 2 | Conversas com E2EE (libsignal), histórico cifrado, estados de entrega | ✅ |
| 3 | Supernó, busca de pessoas, bloquear e remover contatos | ✅ |
| 4 | Mensagens para quem está offline (supernó e amigos como caixa postal) | ✅ / em teste |
| 5 | Rede de supernós, nome `nome#123456`, perfil público, seguir, posts, feed, curtidas, respostas, moderação | 🛠️ em teste |
| 6+ | Vários aparelhos por conta, supernó em produção, revisão de segurança, publicação | planejado |

Detalhes e o que falta: [docs/STATUS.md](docs/STATUS.md) e [docs/fase-5.md](docs/fase-5.md).

> **Projeto em desenvolvimento.** Ainda não passou por revisão de segurança externa. Não use para nada em que a sua
> segurança dependa dele.

## Estrutura do repositório

```
app/                    App Android (Expo SDK 58, React Native, TypeScript)
  src/app/              Telas (Expo Router)
  src/features/         Lógica por funcionalidade (identidade, contatos, mensagens, feed, rede…)
  src/design-system/    Design system "Obsidian"
  modules/onyx-tor/     Módulo nativo Kotlin: Tor, Onion Service, criptografia, protocolo
supernode/              Supernó em TypeScript (Node 22): rede Kademlia, registros, caixa postal
protocol/               Vetores de teste do protocolo (o Kotlin e o TypeScript conferem os mesmos)
docs/                   Decisões de arquitetura (ADRs), fases, design system, marca
```

## Como rodar

**Instalar o app:** baixe o APK da [página de releases](../../releases) (Android 8 ou mais novo).

**Desenvolver:**

```bash
# supernó (opcional; o app conversa por QR code sem ele)
cd supernode
npm install
npm run setup:tor      # baixa o Tor
npm start              # sobe o supernó e imprime o .onion dele

# app (precisa de um APK de desenvolvimento instalado; não roda no Expo Go)
cd app
npm install
npm start
```

- Para apontar o app para o seu supernó ou cluster local, crie `app/supernode.local.json` com
  `{ "seeds": ["<onion>", …] }` (o arquivo não vai para o git).
- Cluster local com vários supernós e painel: `npm run cluster -- up 6` e `npm run painel`, dentro de `supernode/`.
- Supernó em produção (Docker, VPS gratuita, healthcheck): [docs/supernode-deploy.md](docs/supernode-deploy.md).
- Passo a passo completo (APK de desenvolvimento pelo EAS, celulares reais, testes):
  [docs/desenvolvimento.md](docs/desenvolvimento.md).

**Testes:**

```bash
cd supernode && npm test          # supernó
cd app && npm test                # lógica do app
```

## Documentação

- [Especificação original](especificacao_rede_social_descentralizada_tor.md): visão e requisitos.
- [Decisões de arquitetura](docs/decisions/README.md): uma por arquivo, com contexto e alternativas.
- [Roadmap](docs/roadmap.md) e [status](docs/STATUS.md).
- [Design system](docs/design-system.md).

## Licença

[AGPL-3.0-or-later](LICENSE). Quem distribuir uma versão modificada do app ou do supernó, ou oferecê-la como serviço
pela rede, precisa publicar o código-fonte das modificações.
