# 0018 — Contatos como mailbox (Fase 4b)

**Status:** aceita · 2026-11-26 · complementa [0016](0016-mailbox-supernode.md) e [0017](0017-filas-duraveis.md)

## Problema
Com a 4a, mensagem para quem está offline depende de **um** supernó. Se ele cair, a fila de saída (0017) segura a
mensagem, mas a entrega só acontece quando o supernó ou a pessoa voltar. A 4b acrescenta **amigos** como mailbox.

Preocupações do proprietário, que moldaram o desenho:
- a lista de mailboxes do C não pode revelar a terceiros quem são os contatos dele;
- cópias em várias caixas não podem gerar mensagens duplicadas;
- quantas mailboxes usar.

## Papéis
- **C (dono):** quer receber mensagens mesmo offline. Ativa *"Usar amigos como mailbox"*.
- **B (anfitrião):** ativa *"Guardar mensagens de amigos"*. Guarda caixas de contatos aceitos.
- **A (remetente):** contato aceito de C. Recebe a lista de mailboxes do C e deposita nelas quando a entrega direta falha.

## Decisão

### 1. Endereço separado para ser mailbox
Quem ativa "guardar mensagens de amigos" publica um **segundo `.onion`** (chave própria no Keystore), ligado a um
servidor local que **não faz o handshake de identidade**. Esse endereço não aparece no cartão e não tem ligação
verificável com a identidade do B. Desativar remove o serviço e apaga a chave; reativar gera um endereço novo.

### 2. Pedido e concessão (mensagens de controle, cifradas ponta a ponta)
Mensagens de controle viajam como as mensagens normais: cifradas com libsignal, pela fila durável (0017), com conexão
direta ou mailbox. Ids com prefixo `c-` nunca aparecem na conversa.

| Mensagem | De → para | Conteúdo |
|---|---|---|
| `mbx-req` | C → B | pede uma caixa |
| `mbx-grant` | B → C | `.onion` da mailbox, `box` (id da caixa), `fetch` (credencial de busca), `dep` (token de depósito) |
| `mbx-deny` | B → C | recusa (não é mailbox, não é contato aceito, sem espaço) |
| `mbx-list` | C → cada amigo | `ver` e `seal` (chave de selo só daquele amigo); `boxes`: `[{onion, box, dep}]` |
| `mbx-drop` | qualquer lado | encerra uma caixa (dono desistiu, anfitrião desativou, contato removido) |

- B só concede caixa a quem é **contato aceito** dele (não bloqueado). C só pede e aceita caixa de contatos aceitos.
- **Padrão: 3 mailboxes de amigos, configurável até 5**, além do supernó. C pede primeiro aos amigos vistos online
  mais recentemente. Recusa vale por 24 h, e um pedido sem resposta é refeito depois de 30 min.
- **Ligado por padrão** (decisão do dono, 2026-11-26): "guardar" e "usar" começam ligados; dá para desligar.
- **Reciprocidade: quem usa, guarda.** "Usar amigos como mailbox" exige "guardar" ligado: desligar "guardar" desliga
  "usar" e devolve as caixas (`mbx-drop`). O `mbx-req` leva `hosting: true`, e o anfitrião recusa pedidos sem essa
  marca. Limite: é uma regra de cliente honesto. Um app modificado pode mentir a marca. Verificar de fato, por exemplo
  sondando o `.onion` de mailbox de quem pede, revelaria esse endereço ao anfitrião e permitiria ligar caixas a
  amigos, então ficou de fora.

### 3. A lista vai só para contatos aceitos
A lista de C nunca é pública: vai cifrada, só para os contatos aceitos dele (`mbx-list`). Quem recebe guarda só a
versão mais recente (`ver`). Um estranho só vê o supernó.

### 4. Tokens e selo: o anfitrião não sabe quem deposita
- **Depósito:** `put {box, dep, id, blob}`. O token `dep` é o mesmo para todos os amigos de C, então o anfitrião
  só sabe que algum contato de C depositou, não qual. A conexão chega pelo Tor, sem cartão.
- **Busca:** `fetch/ack {box, key}`. Só o C tem a credencial de busca. O anfitrião guarda apenas o hash do token e
  da credencial.
- **Selo:** o `blob` é `AES-256-GCM(chave_do_amigo, envelope)`, onde
  `chave_do_amigo = HMAC-SHA256(segredo_de_C, "onyx-mbx-seal-v1|" + raiz_do_amigo)`.
  - Cada amigo tem uma chave diferente. B também é amigo de C, mas não consegue abrir os depósitos dos outros.
  - C descobre o remetente testando as chaves dos amigos. O remetente é **o amigo cuja chave abriu**: um `from`
    declarado não é aceito.
  - Depois disso, o envelope passa pelas mesmas verificações do supernó (0016): o ratchet autentica, ou cartão +
    assinatura do aparelho para PreKey.
  - Contato removido: a chave dele deixa de ser testada.

### 5. Cifrar uma vez, replicar
A remetente cifra o envelope **uma vez** e deposita a mesma cópia no supernó e em todas as caixas de C, em paralelo.
Basta um depósito dar certo para a mensagem virar **"guardada"**. O detalhe aparece na conversa, ex.:
"no supernó + 2 amigos".

Duplicatas são barradas pelo id da mensagem (memória do nó e banco), e a libsignal recusa a segunda cópia do mesmo
ciphertext.

### 6. Busca pelo dono
C busca as caixas de amigos:
- a cada 3 min;
- ao voltar ao app;
- quando o nó fica pronto.

Em cada busca, C confirma o que recebeu (`ack`, e o anfitrião apaga) e devolve recibos de entrega pelas mailboxes do
remetente. Se a caixa sumiu (anfitrião desativou ou trocou de endereço), C a remove da lista, publica uma nova
versão e pede outra caixa.

## Limites do anfitrião
| Limite | Valor |
|---|---|
| Caixas | até 20 |
| Por caixa | 300 envelopes ou 5 MB |
| Total | 100 MB |
| Envelope | até 64 KB |
| Validade | 14 dias, com limpeza a cada hora |
| Requisições por conexão | até 200 |

Envelopes ficam em arquivos no armazenamento privado do app, sem backup. O conteúdo já está cifrado ponta a ponta e
selado.

## O que cada um vê (riscos residuais)
| Quem | O que vê |
|---|---|
| **B (anfitrião)** | Sabe que a caixa é do C, porque concedeu a ele por uma sessão autenticada. Vê quantos depósitos chegam e quando, mas não de quem nem o conteúdo. |
| **A (remetente)** | Vê endereços `.onion` de mailbox, sem saber de quem são. |
| **Um contato malicioso de C** | Pode encher a caixa até a cota. Ele conhece `dep`. |
| **Quem observa a rede** | Nada além do que o Tor já esconde. |

## Fora desta etapa
- **Rotação de endereços e tokens:**
  - rotação periódica do `.onion` da mailbox;
  - rotação de `dep` ao remover um contato. Hoje o contato removido ainda pode depositar até C pedir caixa nova,
    mas o depósito dele não é aberto, porque a chave de selo dele deixa de ser testada.
- **Remetente selado no supernó.**
- **Preferir mailboxes "sempre ativas":** depende do Foreground Service, que está adiado (0007).

## Consequências
- Com o supernó fora do ar, mensagem para amigo offline ainda pode ser guardada nos amigos em comum que forem mailbox.
- Quem não ativa nada não paga nada: não publica segundo `.onion` e não guarda nada de ninguém.
- Testes:
  - `MailboxHostTest`: tokens, cotas, idempotência, validade;
  - `ContactMailboxesTest`: pedido → concessão → lista → depósito selado → busca, além de recusas e remoção.
