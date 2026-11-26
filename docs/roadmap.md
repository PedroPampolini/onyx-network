# Roadmap — Fases 3 a 5

Plano das próximas fases, consolidado da [especificação](../especificacao_rede_social_descentralizada_tor.md#10-escopo-recomendado-para-um-primeiro-mvp)
e dos ADRs. Cada fase termina com entrega pequena, testada nos dois aparelhos e documentada (`docs/fase-N.md`).

---

## Fase 3

### Username e descoberta (supernó)
Decisões: [0003](decisions/0003-identidade-e-usernames.md), [0004](decisions/0004-supernode-opcional.md),
[0014](decisions/0014-supernode-dev-local.md).

**Requisitos do proprietário:** `@username` globalmente único, **imutável** (avisar com clareza), disponibilidade
verificada na criação. O app deve funcionar com o supernó **offline** (só registrar nome novo exige ele online).

**3.1 — Esqueleto do supernó (`../Onyx-Backend`)**
- Node.js + TypeScript, rodando direto no PC (sem Docker por enquanto), usando o **Tor já instalado** no PC.
- Publica um Onion Service (via `HiddenServiceDir` no `torrc` ou `ADD_ONION` pela porta de controle) apontando
  para um servidor WebSocket local em `127.0.0.1`.
- Implementa o **mesmo handshake** dos celulares (cartão + hello/welcome/auth) → precisa de identidade própria
  (Ed25519) e de vetores de teste compartilhados com o Kotlin (`protocol/test-vectors/`).
- Persistência: SQLite.

**3.2 — Cartório de nomes + log de transparência**
- Regras do nome: `[a-z0-9_]{3,20}`, só ASCII (evita homógrafos), lista de nomes reservados.
- `register {username, card}` → verifica disponibilidade → emite **certificado de nome**
  `{username, root, issuedAt, logIndex}` assinado pela chave do cartório.
- **Log append-only** (árvore de Merkle, estilo Certificate Transparency): cada certificado com prova de inclusão;
  *signed tree head* periódico. Clientes guardam o último tree head e verificam consistência.
- Chave pública do cartório embutida no app.
- Antiabuso no registro: limite por identidade e prova de trabalho leve.

**3.3 — No app**
- Onboarding: escolher `@username` com aviso "não poderá ser alterado" e checagem ao vivo de disponibilidade
  (quando o supernó estiver online; se offline, permitir seguir sem nome e registrar depois).
- Cartão v2 com o certificado do nome; contatos exibem `@nome` verificado.
- **Buscar `@nome`:** cache local → supernó → contatos (fofoca de certificados) → QR.
- O app se conecta ao supernó pelo `.onion` dele (configurável) com o mesmo handshake.
- Estado "supernó indisponível" tratado na UI sem travar nada.

**3.4 — Testes**
- Vetores de teste do protocolo passando em Kotlin e TypeScript.
- Tentativa de registrar nome já usado, nome inválido, certificado falsificado, log inconsistente.

---

## Fase 4

### Mensagens offline e segundo plano
Decisões: [0006](decisions/0006-mensagens-offline.md), [0007](decisions/0007-participacao-como-no.md).

- **Mailboxes escolhidas pelo destinatário** (supernó + até 3 seguidores mútuos que sejam nós + o próprio aparelho),
  publicadas na declaração de localização assinada.
- Remetente deposita o envelope **já cifrado (libsignal)**; bundles de prekeys também publicados nas mailboxes para
  iniciar conversa com alguém offline.
- Expiração 14 dias, remoção após confirmação assinada, deduplicação por id, até 3 cópias + supernó.
- Antispam: só mútuos depositam direto; desconhecidos → pedidos de mensagem com limite de taxa e prova de trabalho.
- **Foreground Service** opcional ("nó sempre ativo"), com opções só Wi-Fi / só carregando; medir bateria.
- Fila durável nativa de entrada (o nó recebe mesmo com o JS suspenso).
- Estados: enviada → **guardada para entrega (N mailboxes)** → entregue → lida (opcional).

---

## Fase 5

### Rede social
Decisão: [0008](decisions/0008-rede-social.md).

- Perfis (nome, foto, bio) com visibilidade escolhida pelo usuário.
- **Seguidores** (modelo Instagram/Twitter), contas **públicas ou privadas** (seguir exige aprovação).
- Posts assinados, servidos pelo nó do autor; push para seguidores online; cache em seguidores e no supernó.
- Posts privados cifrados com *sender keys* (libsignal) para seguidores aprovados; rotação ao remover seguidor.
- Feed agregado pelo supernó quando online; offline, montado do cache (mais lento).
- Curtidas, comentários, repost; moderação (bloquear/silenciar, denúncia e lista de bloqueio no supernó).
- Sem grupos/comunidades por enquanto.

---

## Busca de usuários indexada (futuro)
Pedido do proprietário (2026-11-24): hoje a busca no supernó é **exata** (`@pedro` não encontra `pedro1`,
`pedro2`, `pedropampolini`). Precisamos de um índice mais robusto no supernó:
- busca por **prefixo/trecho** do `@username` e por **nome de exibição** (sem acento, sem diferenciar maiúsculas),
  com ranking (exato > prefixo > trecho) e paginação;
- outros atributos do perfil quando existirem (Fase 5: bio, etc.), respeitando o que a pessoa marcou como público;
- banco adequado: começar com SQLite FTS5 (índice de texto) no próprio supernó; avaliar Postgres/Meilisearch se crescer;
- **privacidade:** só indexar quem optar por ser encontrável; nomes de exibição chegam ao supernó pelo cartão no
  handshake — deixar isso claro na UI e permitir "não aparecer na busca";
- **antiabuso:** limitar enumeração (ex.: mínimo de 3 caracteres, limite por minuto) para não virar lista de todos
  os usuários.
Hoje o app já faz busca **local** (trecho do nome/@ entre os seus contatos, offline) além da busca exata no supernó.

## Supernó distribuído: o que falta no backend (análise de 2026-11-24)
O supernó atual **não** está pronto para rodar em várias instâncias:
- Estado num SQLite local de processo único (`node:sqlite`), e a classe `Registry` executa SQL diretamente.
- As folhas do log ficam num array **em memória** carregado no início; a árvore de Merkle é recalculada inteira
  (ok para milhares de nomes, não para milhões).
- Unicidade do `@username` e índice do log garantidos pela restrição `UNIQUE` e pelo contador **daquela** instância:
  duas instâncias emitiriam o mesmo nome com logs diferentes.

O que já ajuda:
- O **log append-only assinado** é o primitivo certo para replicação: réplicas reproduzem o log e se verificam com
  provas de consistência (o app já faz isso).
- Certificados são verificáveis por qualquer um, offline; leitura (busca/lookup) pode escalar com réplicas.
- O cartão mais recente de cada identidade é só cache — pode ser repassado por fofoca.

Passos, em ordem:
1. **Camada de armazenamento** (interface `RegistryStore`): tirar o SQL de dentro do `Registry`; implementação SQLite
   hoje, Postgres depois. Barato e útil mesmo sem distribuição.
2. **Escrita × leitura:** um único **líder** emite certificados (escrita); **réplicas** só leem o log (lookup, busca,
   tree heads), verificando consistência com o líder.
3. **Merkle persistente** em "tiles" (como o Certificate Transparency moderno) em vez de array em memória.
4. **Decidir o modelo de vários cartórios** (ADR a escrever): líder único + espelhos; cartórios federados com
   namespaces; ou consenso (Raft) entre supernós. Afeta a unicidade do `@username`.
5. Lista distribuída de supernós (seção abaixo) e failover no app.

## Descoberta distribuída de supernós (futuro)
Decisão do proprietário (2026-11-24): o app se conecta ao supernó **automaticamente** (sem QR nem configuração
manual). Hoje o `.onion` e a chave do cartório vêm embutidos no build (`app.json → extra.supernode`).
Evolução planejada para uma arquitetura distribuída:
- Cada nó mantém uma **lista de supernós** conhecidos (`.onion` + chave), assinada/atualizada e trocada entre nós
  por fofoca (ex.: no handshake ou numa RPC `peers.supernodes`).
- O app escolhe supernós da lista (disponibilidade, latência) e faz failover entre eles.
- Lista inicial embutida no app (bootstrap), como a lista de autoridades de diretório do Tor.
- Pré-requisito: definir como vários cartórios convivem sem quebrar a unicidade do `@username` (ex.: um cartório
  principal com espelhos do log, ou cartórios federados com namespaces) — decidir antes de implementar.

## Depois do MVP — fases 6 a 9
Organização aprovada pelo proprietário em 2026-11-24. O MVP termina na Fase 5.

### Fase 6 — Conta portátil
Trocar de celular sem perder nada (ADR 0009).
- Backup cifrado de contatos e histórico (chave derivada da frase), guardado no supernó e/ou exportado em arquivo.
- Vários aparelhos na mesma identidade: a raiz assina uma chave por aparelho; vincular aparelho novo por QR;
  revogação. Sessões Signal por aparelho (hoje o endereço é fixo no aparelho 1).
- Testar a recuperação do `@username` ao restaurar a frase.

### Fase 7 — Supernó em produção
- Docker Compose (supernó + Tor em containers; `TOR_MODE=external` já existe) e VPS (Oracle Free Tier / Hetzner).
- Busca indexada ([seção acima](#busca-de-usuários-indexada-futuro)).
- Camada de armazenamento (`RegistryStore`) — passo 1 do [supernó distribuído](#supernó-distribuído-o-que-falta-no-backend-análise-de-2026-11-24).
- Backup das chaves do cartório; monitoramento básico.

### Fase 8 — Segurança para lançamento
- Revisão de segurança externa (handshake ADR 0011, integração libsignal ADR 0013, cartório ADR 0015).
- Rotação da signed prekey e da Kyber prekey.
- Fofoca de tree heads entre aparelhos; antiabuso no registro de `@` (prova de trabalho) e na busca.
- Modelo de ameaça documentado (o que está e o que não está protegido).

### Fase 9 — Publicação
- Play Store e/ou F-Droid: justificativa do Foreground Service, revisão de bateria e permissões, política de privacidade.
- Build de release assinado, atualização do `tor-android`, lint.

### Depois
- Vários supernós distribuídos (líder/réplicas, Merkle persistente, modelo de vários cartórios, lista distribuída e
  failover no app).
- iOS (reimplementar o módulo nativo).
