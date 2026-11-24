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

## Depois do MVP
- Backup cifrado do histórico e multiaparelho (ADR 0009).
- Mover o supernó para VPS (Oracle Free Tier / Hetzner) com Docker Compose (ADR 0004).
- Revisão de segurança externa; publicação (Play Store e/ou F-Droid); iOS.
