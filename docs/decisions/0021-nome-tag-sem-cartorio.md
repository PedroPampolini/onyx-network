# 0021 — Nome `pedro#123456` sem cartório e perfil público na rede

- **Status:** aceita (2026-12-02) · **substitui** o [0015](0015-username-cartorio.md)
- **Contexto:** Fase 5a ([fase-5.md](../fase-5.md)). O proprietário quer uma rede sem pontos sensíveis, então nada
  de cartório central. Ao mesmo tempo:
  - quer um processo "chato" para obter o nome;
  - quer que buscar `pedro` mostre todos os pedros.

  Fazer todos os supernós votarem não resolve, porque qualquer um sobe 500 supernós e vira maioria (Sybil). Uma
  blockchain própria, numa rede pequena, seria reescrita por quem tiver uma GPU.

## Decisão

### 1. Nome de usuário + tag
Há dois nomes no perfil:
- **Nome de usuário:** o `pedro` de `pedro#123456`. É o que vai na busca e no `#`.
  - 3 a 20 caracteres de `[a-z0-9_.]`, sem começar ou terminar com ponto e sem `..`.
  - Normalização: minúsculas e sem acento (NFD, sem marcas). Caracteres inválidos **não** são removidos em silêncio:
    o usuário vê o erro.
- **Nome de exibição:** texto livre ("Pedro Mendes"), **não é único** e muda a qualquer hora, sem prova. Também vira
  o nome do cartão.

A **tag** (6 dígitos) é presa à chave raiz **e** ao nome de usuário (tag v2):
```
h = Argon2id(senha = "onyx-tag-v2|<raiz>|<nome de usuário>|<nonce>", sal = SHA-256("onyx-tag-v2")[0..16],
             19 MiB, 2 iterações, paralelismo 1, 32 bytes, versão 0x13)
válida se h começa com 6 bits zero (~64 tentativas);   tag = uint32BE(h[4..8]) mod 1 000 000
```
- **Por que o nome entra na conta:** na v1 a tag era só da chave. Quem tivesse a mesma tag de outra pessoa por acaso
  (com milhões de usuários, ~1 em cada milhão tem a sua tag) viraria "o-nome-dela#tag" **de graça**, só trocando o
  nome — a pergunta do proprietário: "se eu sou fulano#123123 e existe ciclano#123123, e eu troco para ciclano?".
  Na v2, a prova de "fulano" não vale para "ciclano". Chegar a um `nome#tag` específico custa ~1 milhão de provas,
  trocando de nome ou não.
- **Trocar o nome de usuário = prova nova = tag nova** (~1 min de novo). O nome antigo sai do índice, levando a prova
  dele. Contatos e conversas não mudam (são presos à raiz).
- **Nonces** em base 36 a partir de 0: busca determinística. Restaurar a frase e usar o mesmo nome de usuário gera
  **a mesma tag**.
- **Custo:**
  - para o dono, por nome: ~64 Argon2id em média, mas é sorteio (no PC, uma levou 1 s e outra 19 s). No aparelho
    ainda vai ser medido; a meta é uma média de 30–60 s no Redmi;
  - para conferir: um Argon2id (~50 ms no PC);
  - para chegar ao `nome#tag` de outra pessoa: ~1 milhão de provas.
- **Mesmo `nome#tag` em contas diferentes** (acaso, ~1 em um milhão por nome): a UI mostra as duas com "nome
  repetido, confira", e o app nunca escolhe uma em silêncio. As conversas continuam presas à raiz (TOFU), então o
  nome serve só para **descobrir** pessoas.

### 2. Registros novos na rede (ADR 0020)
| tipo | corpo | chave | regra |
|---|---|---|---|
| `profile` | `{name, display, bio, photo, tag, nonce}` | `profile:<raiz>` | `ts` maior substitui |
| `name` | `{name, tag, nonce, active}` | `name:<nome>` (uma por autor) | `ts` maior substitui; `active:false` = saiu do nome |
| `blob` | `{mime, data}` (até ~100 KB, jpeg/webp/png) | `blob:<SHA-256 dos bytes>` | imutável |
| `card` | `{card: "onyx1:…"}` | `card:<raiz>` | `issuedAt` maior substitui; o cartão precisa ser da própria raiz |

- `profile` e `name` levam a prova da tag **do nome que está no próprio registro**. O supernó **confere antes de gravar** e mantém um cache. Conferências
  novas são limitadas a 120 por minuto, para que perfis falsos em massa não travem a CPU.
- **Índice de nomes:** no máximo 1.000 contas por nome em cada supernó.
- **`card` é público:** quem acha o perfil e toca em "Conversar" recebe o `.onion` e a chave do aparelho. É o mesmo
  que o `uname.lookup` entregava antes. Sem esse registro, não daria para conversar a partir da busca.
- **Novas RPCs anônimas:**
  - `name.search {name}`: as entradas ativas daquele nome;
  - `rec.blob {hash}`: a imagem pelo hash.

### 3. App
- **Nativo:** `Tag` (Argon2id do BouncyCastle; uma prova guardada por nome de usuário) e, no `NetClient`, `searchName`, `profile`, `card` e `blob`. Tudo
  é conferido (assinatura e prova da tag) antes de ir para a UI.
- **Módulo:** `myTag(nome)`, `mineTag(nome)` (com progresso em `onTagProgress`), `cancelMineTag`, `myProfile`,
  `publishProfile`, `getProfile`, `searchName`, `getCard` e `getBlob`.
- **Publicar** grava, nos K responsáveis de cada chave:
  - a foto nova, se houver;
  - a saída do nome antigo, se o nome mudou;
  - a entrada no índice de nomes;
  - o perfil;
  - o cartão.

  Ao ficar "pronto", o app **republica** o perfil, o que mantém as réplicas e atualiza o cartão.
- **Telas:**
  - criar/editar perfil (foto recortada para 512 px em WEBP até ~100 KB, bio de até 300 caracteres, barra de
    progresso da tag);
  - perfil de outra pessoa (com "Conversar" e aviso de nome repetido);
  - busca por nome;
  - aba Perfil mostrando o `nome#tag`.
- O nome de exibição do perfil também vira o nome do cartão, que é o que os contatos veem no chat.

### 4. Cartório removido (fim do ADR 0015)
- **Supernó:**
  - saem `src/registry/` (certificado, Merkle, cartório) e as RPCs `uname.*` e `log.*`;
  - o "cartão mais recente" (ADR 0019) passou para `src/cards.ts`.
- **App:**
  - saem `UsernameCert`, o log de transparência, `setUsernameCert`, `verifyUsernameInLog` e `verifyLogConsistency`;
  - saem a tela de `@username`, o cache de buscas e o alarme de log reescrito;
  - `uc` em cartões antigos é aceito e ignorado.
- **Contatos:** a coluna `username` fica, mas passa a guardar `nome#tag` (vindo do perfil) e sem `@`.
- **Vetores:** saem as seções `usernameCert`, `merkle` e `sth`, e entra a seção `profile` (Argon2id, tags, nomes e
  os quatro registros).

## Consequências
- **Não há mais nome de usuário exclusivo.** O que é exclusivo é o par `nome#tag`, e mesmo ele só "com alta
  probabilidade".
  O aviso de nome repetido cobre o resto.
- **Busca só por nome exato.** Prefixo (`ped`) não funciona, porque o DHT só faz busca exata.
- **Perfil é público e copiável.** A UI avisa na tela de edição.
- **A dificuldade (6 bits) e a memória (19 MiB) ainda precisam ser calibradas no Redmi.** Mudar qualquer um dos dois
  exige `onyx-tag-v3`.
- O endereço do supernó continua em `expo.extra.supernode.registryKey`. O nome do campo é histórico: hoje é só a
  chave da identidade do supernó.
