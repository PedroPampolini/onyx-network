# Registro de decisões arquiteturais (ADRs)

Cada arquivo registra **uma** decisão: contexto, decisão, alternativas e consequências.
Status possíveis: `proposta`, `aceita`, `substituída por NNNN`.

| # | Decisão | Status |
|---|---|---|
| [0001](0001-plataforma-e-stack.md) | Android primeiro · Expo/React Native + núcleo nativo Kotlin | aceita |
| [0002](0002-tor-embutido.md) | Tor embutido (tor-android) e Onion Service com chave persistente | aceita |
| [0003](0003-identidade-e-usernames.md) | Identidade por chave, usernames globais e imutáveis via cartório + log de transparência | aceita |
| [0004](0004-supernode-opcional.md) | Supernó opcional em TypeScript, hospedado em VPS (não Lambda) | aceita |
| [0005](0005-criptografia-e-licenca.md) | E2EE com libsignal · licença AGPL-3.0 | aceita |
| [0006](0006-mensagens-offline.md) | Mailboxes escolhidas pelo destinatário · estados de entrega | aceita |
| [0007](0007-participacao-como-no.md) | Participação como nó: opcional com reciprocidade · segundo plano | aceita |
| [0008](0008-rede-social.md) | Seguidores, feed, contas públicas/privadas | aceita |
| [0009](0009-recuperacao-e-dispositivos.md) | Frase de recuperação e múltiplos dispositivos | aceita |
| [0010](0010-design-system-obsidian.md) | Design system "Obsidian", escuro por padrão | aceita |
| [0011](0011-identidade-fase-1.md) | Chaves, cartão de identidade e handshake autenticado (Fase 1) | aceita |
| [0012](0012-historico-cifrado.md) | Histórico local cifrado com SQLCipher | aceita |
| [0013](0013-e2ee-libsignal.md) | Criptografia ponta a ponta com libsignal (PQXDH + Double Ratchet) | aceita |
| [0014](0014-supernode-dev-local.md) | Supernó em desenvolvimento: local no PC, sem Docker, Tor do sistema | aceita |
| [0015](0015-username-cartorio.md) | @username: cartório, log de transparência, QR com tudo, minúsculas | substituída por 0021 |
| [0016](0016-mailbox-supernode.md) | Mensagens offline: supernó como mailbox, pacotes de chaves, recibos (Fase 4a) | aceita (a caixa foi para a rede em 0023) |
| [0017](0017-filas-duraveis.md) | Filas duráveis: saída com novas tentativas automáticas, entrada até gravar | aceita |
| [0018](0018-contatos-como-mailbox.md) | Contatos como mailbox: .onion separado, tokens, selo por amigo (Fase 4b) | aceita |
| [0019](0019-restauracao-endereco-e-backup.md) | Restaurar a frase recupera o .onion (derivado) e os contatos (backup cifrado no supernó) | aceita |
| [0020](0020-rede-de-supernos.md) | Rede de supernós: Kademlia, registros assinados, entrada com checagem de volta e quarentena (Fase 5.0) | aceita |
| [0021](0021-nome-tag-sem-cartorio.md) | Nome `pedro#123456` sem cartório (tag por prova de trabalho), perfil público, busca por nome (Fase 5a) | aceita |
| [0022](0022-posts-e-feed.md) | Posts e feed: log encadeado por autor, leitura conferida, feed cronológico, seguir local e privado, respostas e curtidas, moderação pessoal e do operador, fila de envio e adiantamento (Fases 5b–5e) | aceita |
| [0023](0023-mailbox-na-rede.md) | Mailbox na rede: caixa nos K supernós de `mbox:<raiz>`, fim do supernó principal, `app.json` só com sementes | aceita |

Respostas às "decisões em aberto" da [especificação](../../especificacao_rede_social_descentralizada_tor.md#9-decisões-ainda-em-aberto)
estão distribuídas nesses ADRs.
