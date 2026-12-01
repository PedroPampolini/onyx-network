# 0019 — Restaurar a frase recupera endereço e contatos

- **Status:** aceita (2026-11-26)
- **Contexto:** teste real. O usuário A apagou o app, reinstalou e restaurou as 24 palavras. A identidade e o
  @username voltaram, mas:
  - os contatos não voltaram;
  - o `.onion` de A mudou, porque era aleatório e guardado só no aparelho;
  - o contato B ficou com o endereço antigo e não conseguia mais mandar mensagem.

## Decisão

### 1. `.onion` derivado da frase
A chave do Onion Service do **aparelho principal** é derivada da chave raiz:
- `semente = HMAC-SHA512(raiz, "onyx-onion-v1|0")[0..32]`;
- chave expandida Ed25519 (RFC 8032), entregue ao Tor como `ADD_ONION ED25519-V3:<base64>`.

A mesma frase gera o mesmo endereço, inclusive depois de restaurar. O endereço **não muda nunca**: não haverá
rotação (decisão do proprietário). A chave aleatória das versões anteriores deixa de ser usada, então quem já tinha o
app muda de endereço uma única vez, e o item 3 cobre essa troca.

O índice `|0` reserva espaço para multiaparelho: aparelhos vinculados usariam `|1`, `|2`…, cada um com endereço
próprio.

### 2. Backup cifrado de contatos no supernó
- Conteúdo: a lista de contatos (raiz, nome, `.onion`, aparelho, cartão, status, @username), incluindo
  bloqueados e pedidos. As conversas ficam de fora.
- Cifra: AES-256-GCM, com chave `HMAC-SHA512(raiz, "onyx-backup-v1")[0..32]` e AAD
  `"onyx-backup-v1|"+raizPública`. Formato `obk1.<base64url(iv‖ct)>`.
- Supernó:
  - guarda um blob opaco por raiz (`backup.put {blob, ts}` e `backup.get`) e só o entrega a quem prova ser aquela
    raiz no handshake;
  - limite de 384 KB;
  - recusa `ts` mais antigo que o guardado, para que um celular velho ainda ligado não apague o backup do novo.
- App:
  - grava 10 s depois de qualquer mudança nos contatos, e só se a lista mudou;
  - **nunca grava antes de ler o backup existente**, senão um aparelho recém-restaurado, com a lista vazia, apagaria
    o backup;
  - ao restaurar, os contatos do backup entram e os que já existem no aparelho não são alterados.

### 3. Cartão mais recente pelo supernó
O supernó já guarda o cartão de cada conexão (`rememberCard`). Agora ele só substitui o cartão guardado por um
**mais novo** (`issuedAt`) e o expõe em `card.get {root}`.

Quando um contato fica inalcançável (mensagem foi para a fila, ou a conexão falhou), o app pede o cartão dele, no
máximo a cada 10 min por contato. O cartão novo só é aplicado se:
- a assinatura da raiz confere;
- a raiz é a mesma;
- é mais novo que o cartão salvo.

Aplicado o cartão, o `.onion` e a chave de aparelho do contato são atualizados e a fila de saída é redirecionada
(`updatePeerOnion`).

### 4. Backup automático do Android desligado
`allowBackup: false`. O backup do Android devolvia o banco e os segredos, mas não a chave do Keystore, o que deixava
tudo ilegível ("file is not a database"). Além disso, o `secureDb` recria o banco vazio quando a chave não abre o
arquivo.

## Consequências
- **A frase é a conta.** Quem a tiver assume perfil, @username, endereço e contatos. A UI diz
  isso na criação e na restauração.
- **Dois celulares com a mesma frase disputam o endereço.** O Tor entrega a um ou a outro, sem previsão. A tela de
  restaurar pede para apagar o app do aparelho antigo. Multiaparelho de verdade usará índices diferentes.
- **A criptografia é refeita.** As chaves Signal continuam por instalação, não derivadas da frase. Depois de
  restaurar, os contatos veem que o número de segurança mudou (TOFU, ADR 0013).
- **O supernó aprende metadados:** que uma raiz tem backup, o tamanho e quando muda. O conteúdo ele não lê.
- **Sem supernó configurado**, não há backup nem atualização de cartão. O endereço fixo continua resolvendo o caso
  mais comum.

## Fora do escopo
- Backup das conversas, que exige tamanho, paginação e talvez armazenamento em vários supernós.
- Replicar o backup em vários supernós (supernó distribuído, ver roadmap).
- Multiaparelho.
