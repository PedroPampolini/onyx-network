# 0016 — Mensagens offline: supernó como mailbox (Fase 4a)

**Status:** aceita · 2026-11-26 · implementa a primeira parte de [0006](0006-mensagens-offline.md) · desde
[0023](0023-mailbox-na-rede.md) a caixa fica nos K supernós da rede, não mais num supernó fixo

## Decisão
A Fase 4 é dividida em:
- **4a (esta):** o supernó é uma mailbox sempre ligada. Permite mandar mensagem para quem está offline — inclusive
  **iniciar** uma conversa cifrada com quem nunca esteve online junto com você.
- **4b:** contatos aceitos que ativarem "ser mailbox" também guardam mensagens dos amigos (no lugar de "seguidores
  mútuos", que só existem na Fase 5).
- **4c:** "nó sempre ativo" (Foreground Service) e fila nativa durável.

## Como funciona
**Envio.** O app tenta a conexão direta (como antes). Se falhar (3 tentativas) ou se o destino falhou nos últimos
3 min, a mensagem vai para a mailbox: é cifrada com libsignal e depositada no supernó (`mbox.put`). Estado na
conversa: **"guardada para entrega · no supernó"**. Sem supernó/offline: "falhou".

**Sem sessão cifrada ainda?** O destinatário publica no supernó **pacotes de chaves** (`keys.put`): 25 bundles, cada
um com uma prekey de uso único reservada só para isso, + um pacote de reserva sem prekey de uso único (PQXDH segue com
signed prekey + Kyber). O remetente pega um (`keys.get` — o supernó o entrega uma única vez) e cria a sessão.

**Recebimento.** O nó busca a caixa a cada 60 s, quando a conexão com o supernó abre e quando o app volta ao primeiro
plano (`mbox.fetch`), decifra, mostra e confirma (`mbox.ack` — o supernó apaga). Depois devolve um **recibo de
entrega** cifrado (`{"k":"rcpt","ids":[…]}`) pela mailbox do remetente → a mensagem vira **"entregue"** para ele.

## Segurança — o supernó não é confiável para dizer quem mandou
O supernó informa o depositante (`from`, a identidade autenticada no handshake), mas o app não confia nisso:
- **Mensagem normal** (sessão já existe): só decifra com a sessão de `from` — o Double Ratchet autentica.
- **Mensagem que inicia sessão** (PreKey): o envelope leva o **cartão** do remetente, a **chave Signal** e a
  **assinatura do aparelho** sobre ela. O app exige: cartão válido **e** raiz == `from` **e** aparelho assina a chave
  Signal **e** a chave dentro da mensagem PreKey é essa mesma. Sem isso, um supernó malicioso poderia rotular a
  mensagem de um atacante como vinda de outra pessoa.
- **Pacotes de chaves** levam o cartão + assinatura do aparelho do dono; o remetente confere que o pacote é mesmo da
  identidade pedida (o supernó não consegue trocar as chaves de alguém pelas de um atacante).
- Testes: `MailboxEnvelopeTest` (ida e volta, rótulo falso de remetente, cartão de outra pessoa, pacote de outra
  identidade, prekeys reservadas, pacote de reserva).

## O que o supernó vê (limitação documentada)
Não lê conteúdo. Vê: quem deposita para quem, quando, quantas mensagens e o tamanho (com padding de 160 bytes).
Reduzir isso (ex.: "remetente selado", como o Signal faz) fica para depois.

## Limites (supernó)
Validade 14 dias; até 500 envelopes / 10 MB por destinatário; até 100 pendentes de um mesmo remetente para um mesmo
destinatário; envelope ≤ 64 KB; 60 RPC/min por conexão; até 100 pacotes de chaves por identidade.

## Limitações conhecidas
- Confirmação ao supernó (`ack`) acontece logo depois de entregar ao JS: se o app morrer nesse intervalo, a mensagem
  pode se perder. A fila nativa durável da 4c resolve.
- Recibo de entrega vai sempre pela mailbox (até ~60 s de atraso mesmo com os dois online).
- Só um supernó. Sem ele, a mensagem fica na fila de saída ([0017](0017-filas-duraveis.md)) e pode ser guardada em
  caixas de amigos ([0018](0018-contatos-como-mailbox.md)).
