# Fase 5: rede de supernós e rede social (planejamento)

Planejamento combinado com o proprietário em 2026-12-01. Ainda não foi implementado: este documento serve para
relembrar o que deve ser feito e por quê. Os ADRs (0020 a 0022) serão escritos no início de cada etapa, a partir
daqui.

| Etapa | Conteúdo | Estado |
|---|---|---|
| 5.0 | Rede de supernós: Kademlia, entrada de supernó, registros assinados, leitura anônima, cluster local + painel | 🛠️ implementada, aguardando teste do proprietário — [ADR 0020](decisions/0020-rede-de-supernos.md) |
| 5.0b | Backup de contatos nos K supernós mais próximos (sai do supernó fixo) | 🛠️ implementada, aguardando APK e teste nos celulares |
| 5.0c | Observador da rede (painel só leitura para produção, por amostragem) | 🛠️ implementada (testada no cluster local) |
| 5a | Perfil público + nome `pedro#123456` (sem cartório) + busca por nome; remove o cartório da Fase 3 | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0021](decisions/0021-nome-tag-sem-cartorio.md) |
| 5b | Seguir (lista local, separada dos contatos do chat) | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0022](decisions/0022-posts-e-feed.md) |
| 5c | Posts de texto + feed cronológico + apagar post | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0022](decisions/0022-posts-e-feed.md) |
| 5d | Interações (respostas e curtidas) | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0022](decisions/0022-posts-e-feed.md) |
| 5e | Moderação local (bloquear, silenciar, política do operador) | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0022](decisions/0022-posts-e-feed.md) |
| 5f | Imagens em posts, só se não pesar | 📋 opcional |
| — | Mailbox distribuída (fim do supernó principal) | 🛠️ implementada, aguardando APK e teste nos celulares — [ADR 0023](decisions/0023-mailbox-na-rede.md) |
| — | Pendências de 2026-12-02 (fila, feed, órfãos, docs) | 📋 [ver lista](#pendências-de-desenvolvimento-levantadas-em-2026-12-02) |

---

## Decisões do proprietário (2026-12-01)

1. **Qualquer pessoa pode rodar um supernó** (código aberto). Por isso, **os supernós nunca guardam nada sensível ou
   sigiloso**. Eles só guardam:
   - dados **públicos e assinados** pelo autor;
   - dados **cifrados pelo celular**, que o supernó não consegue abrir.

   Isso vale para todo o código daqui em diante.
2. **Sem pontos sensíveis na rede.** Nenhum supernó é especial: nada de cartório central nem de "supernós oficiais"
   com poder extra. As sementes (lista inicial embutida no app) servem só para entrar na rede, e qualquer supernó
   serve de entrada.
3. **@username sem cartório:**
   - O nome tem uma tag numérica de 6 dígitos derivada da chave, no formato `pedro#123456`.
   - A busca é por nome, sem a tag: buscar `pedro` lista todos os pedros.
4. **Tudo público na V1.** Não haverá contas privadas. A conversa privada continua sendo o chat E2EE.
5. **Kademlia de verdade desde a 5.0**, com busca em vários saltos. Numa rede pequena ela termina em 1 salto.
6. **Backup** vai para os K supernós mais próximos (5.0b). A **mailbox** distribuída fica como pendência detalhada.
7. **Entrada aberta de supernós, com proteções:** checagem de volta, quarentena, limite por hora e verificação
   independente.
8. **Feed só cronológico**, sem algoritmo.
9. **Foto de perfil comprimida** (cerca de 512 px e 100 KB). Foto em post só se não pesar.
10. **Teste real no Tor** com 6 supernós locais, depois um 7º entrando na rede. O proprietário quer:
    - logs individuais;
    - comandos por supernó;
    - um painel web.

---

## 1. Modelo de dados nos supernós

### O que o supernó PODE guardar
| Tipo | Conteúdo | Assinado por | Público? |
|---|---|---|---|
| `node` | Registro de supernó: `.onion`, chave, versão, data | chave do supernó | sim |
| `profile` | Perfil: nome, tag, nome de exibição, bio, ponteiro da foto, prova da tag | raiz do autor | sim |
| `entry` | Entrada do log do autor (post, apagamento, interação) | raiz do autor | sim |
| `head` | Cabeça do log: último `seq` e hash da última entrada | raiz do autor | sim |
| `blob` | Arquivo endereçado pelo próprio hash (foto de perfil; depois, imagens de post) | (o hash basta; quem aponta é assinado) | sim |
| `name` | Entrada do índice de nomes: `nome → raiz` + prova da tag | raiz do autor | sim |
| `backup` | Backup de contatos cifrado (`obk1.…`) | raiz (para gravar) | **cifrado** |

### O que o supernó NUNCA guarda
- Quem leu o quê. As leituras são anônimas e não ficam em log.
- Quem segue quem. Seguir é uma lista local no celular.
- Conteúdo de conversas. A mailbox atual já guarda só envelopes cifrados, e isso continua.
- Senha, endereço, telefone ou qualquer dado privado. O app não tem esses dados, e o formato não deixa espaço para
  eles.
- O log do supernó não grava raiz nem `.onion` de quem fez uma leitura.

### Envelope comum dos registros
```
{ v: 1, type, author: <raizPública b64url>, ts, body: {...}, sig }
sig = Ed25519(raiz, "onyx-rec-v1|" + type + "|" + json-canônico(sem sig))
```
- O supernó **verifica a assinatura antes de gravar** e recusa registros inválidos, grandes demais ou acima da cota.
- Gravar não exige identificação na conexão: a assinatura no registro prova a autoria.

### Log encadeado por autor
- Cada `entry` tem `{seq, prev, ts, kind, ...}`:
  - `prev` é o hash da entrada anterior; `seq` começa em 1;
  - `kind` pode ser `post`, `delete` ou, mais adiante, `reply` e `like`.
- O `head` assinado traz `{seq, hash}`.
- O app guarda o **maior `seq` já visto** de cada autor e consulta pelo menos 2 dos K supernós. Um supernó que
  entregue uma cabeça antiga é ignorado.
- Se faltar uma entrada (um buraco), dá para detectar e pedir a outro supernó. Isso não invalida o resto.
- Apagar é uma entrada `delete {hash}`:
  - os supernós removem o conteúdo do post apagado e mantêm a entrada;
  - a UI avisa que quem já copiou pode ter guardado.
- Edição fica fora da V1 (apagar e postar de novo).

### Limites (iniciais, ajustáveis)
- Post: até 2.000 caracteres e 4 KB por entrada.
- Perfil:
  - bio de até 300 caracteres e nome de exibição de até 40;
  - foto de 512 × 512 em WebP/JPEG, até cerca de 100 KB.
- **Cota por autor e por supernó:** 20 MB. Acima disso, o supernó guarda só as entradas mais recentes. A cópia
  completa fica no celular do autor.
- Índice de nomes: até 1.000 raízes por nome em cada supernó.

### Onde cada coisa fica (chave no DHT)
| Registro | Chave (SHA-256) |
|---|---|
| perfil | `H("profile:" + raiz)` |
| log + head | `H("log:" + raiz)` |
| índice de nome | `H("name:" + nomeNormalizado)` |
| blob | `H(conteúdo)` |
| backup | `H("backup:" + raiz)` |

Cada registro fica nos **K = 3 supernós mais próximos** da chave (distância XOR com o ID do supernó).

### Republicação e reparo
- **Autor:** o celular guarda o próprio log completo. Ao abrir o app, e a cada 6 h com ele aberto, republica o
  head, o perfil e as entradas que faltarem em cada um dos K.
- **Leitor:** se percebe que um dos K está atrasado (head menor), envia a esse supernó o head e as entradas que
  já tem ("reparo na leitura"). Isso funciona porque o que vale é a assinatura, não quem entrega.
- **Supernós:** sincronizam entre si a cada 10 min (anti-entropia). Comparam heads e trocam o que falta, só entre
  os K responsáveis.

---

## 2. Rede de supernós (5.0)

### Identidade e roteamento
- Cada supernó já tem uma chave Ed25519 (o `.onion` dele). O ID no DHT é `SHA-256(chavePública)`, com 256 bits.
  Como o ID vem da chave, o supernó não escolhe a posição.
- **Kademlia:**
  - k-buckets de 8 entradas, buscas com α = 3 em paralelo e K = 3 réplicas por registro;
  - busca iterativa em vários saltos (`find_node`, `find_value`).
- O app guarda em cache os supernós conhecidos e os K de cada chave já buscada, então normalmente vai direto
  (1 salto).

### Transporte
- Supernó ↔ supernó: WebSocket pelo Tor. Cada supernó ganha uma **porta SOCKS própria e automática** (hoje é
  `SocksPort 0`). As conexões abrem com o handshake de supernó, em que cada lado assina com a chave do `.onion`.
- App → supernó:
  - **operações de rede social e DHT:** conexão **anônima**, sem handshake de identidade, como o cliente da mailbox
    de amigos;
  - **mailbox atual:** continua com o handshake de raiz.
- Testes automáticos (`npm test`): o transporte "direto" em memória ou localhost só existe para os testes rodarem
  rápido. O teste do proprietário é sempre no Tor.

### RPCs
**Entre supernós (handshake de supernó):**
- `net.ping`;
- `net.join` e o desafio da checagem de volta;
- `net.announce` (divulgação de um supernó novo);
- `net.find_node`;
- `rec.store`;
- `rec.find`;
- `rec.sync` (anti-entropia).

**Do app (anônimo):**
- `net.seeds` (amostra de supernós ativos);
- `net.find_node`;
- `rec.get {key}`;
- `rec.put {record}`, gravação validada pela assinatura;
- `log.head`;
- `log.entries {root, from, to}`;
- `name.search {nome}`;
- `blob.get` e `blob.put`.

### Entrada de um supernó novo (join)
1. **Pedido:** o supernó novo manda `net.join` assinado (`{onion, chave, versão, ts}`) a **qualquer** supernó que
   conheça (semente).
2. **Checagem de volta:** quem recebe conecta no `.onion` informado e pede a assinatura de um desafio aleatório.
   Um endereço inexistente ou uma chave diferente fazem o pedido ser recusado.
3. **Quarentena:** o supernó novo fica em observação. Ele é conhecido, mas ainda não é indicado aos apps nem conta
   entre os K de nenhuma chave, e recebe pings periódicos. A duração é de 1 h em produção e 1 min no cluster de
   teste.
4. **Divulgação:** depois da quarentena, `net.announce` aos outros supernós. **Cada supernó refaz a checagem de
   volta por conta própria**, sem confiar em quem anunciou.
5. **Limites:** cada supernó aceita no máximo 10 supernós novos por hora no total, e no máximo 2 por hora vindos do
   mesmo anunciante. Pedidos repetidos do mesmo `.onion` são ignorados por 10 min. No teste, os valores são
   configuráveis.
6. **Rebalanceamento:**
   - quando o novo passa a estar entre os K de uma chave, os supernós que guardam aquela chave enviam os registros
     a ele;
   - ele **verifica a assinatura de tudo** o que recebe;
   - os antigos donos mantêm a cópia por 24 h.
7. **Saída e queda:** um supernó que falha nos pings por 24 h (3 min no teste) é removido. Os registros pelos quais
   ele respondia são re-replicados pelos outros K.

### Riscos conhecidos (documentar no ADR 0020)
- **Sybil perto de uma chave:** alguém pode gerar muitas chaves até ter supernós perto de `H("log:"+raiz)` de uma
  vítima.
  - O pior caso é **esconder** posts, nunca forjá-los, por causa da assinatura.
  - Mitigações:
    - leitura em mais de um dos K;
    - republicação pelo autor;
    - a quarentena;
    - preferir supernós com mais tempo de rede ao escolher os K, a avaliar.
- **Eclipse de um supernó novo** (só conhecer supernós maliciosos): mitigado com várias sementes e a checagem de
  volta.
- **Latência do Tor no feed:** com muitos autores seguidos, são muitas buscas. Mitigações:
  - cache dos K por autor;
  - agrupar pedidos por supernó (`log.head` em lote);
  - atualizar o feed em segundo plano enquanto o app estiver aberto.

---

## 3. Nomes sem cartório: `pedro#123456` (5a)

### Formato
- **Nome de usuário:**
  - 3 a 20 caracteres `[a-z0-9_.]`;
  - normalizado: minúsculas, sem acento, sem espaço;
  - **pode mudar** quando o dono quiser, mas isso gera **tag nova** (ver abaixo).
- **Tag:** 6 dígitos presos à raiz **e** ao nome de usuário (tag v2, decidido em 2026-12-02). Ela vem de uma prova de
  trabalho sobre os dois. A v1 (só a chave) deixava quem tivesse a mesma tag por acaso virar "outro-nome#tag" de
  graça, só renomeando.
- **Nome de exibição:** texto livre ("Pedro Mendes"), não é único e muda a qualquer hora, sem prova.
- Na UI aparece `pedro#123456`. Nas conversas, quem já é contato continua fixado pela raiz (TOFU), então o nome é
  só para **descoberta**.

### Como a tag é gerada (o processo "chato")
- O celular procura um `nonce` tal que `Argon2id("onyx-tag-v2|raiz|nome|nonce")` comece com `d` bits zero
  (19 MiB, 2 iterações; `d` = 6 por enquanto). Detalhes no [ADR 0021](decisions/0021-nome-tag-sem-cartorio.md).
- Os próximos 20 bits, módulo 1.000.000, viram a tag.
- **Meta:** cerca de 30 a 60 s no Redmi Note 8 Pro. Ajusta-se `d` na calibração, e o valor fica no protocolo.
- **Verificação:** um único Argon2id (cerca de 0,3 s).
  - O supernó verifica antes de aceitar o perfil ou a entrada no índice.
  - O app verifica ao abrir um perfil e guarda o resultado em cache.
- **Por que 6 dígitos e não 4:** a tag vem da chave e do nome, e um atacante pode tentar chaves até cair num
  `nome#tag` específico.
  Cada tentativa custa uma prova de trabalho inteira.
  - Com 4 dígitos seriam cerca de 10 mil provas, poucas horas num PC.
  - Com 6 dígitos são cerca de 1 milhão, meses de CPU.
  - Entre usuários honestos, a chance de dois "pedro" caírem na mesma tag é baixa: cerca de 0,5% com 100 pedros.
- **Nome e tag repetidos** (mesmo `nome#tag` com raízes diferentes): a busca mostra os dois com o aviso "nome
  repetido, confira pelo QR". O app nunca escolhe um deles em silêncio.

### Busca por nome
- O índice `H("name:" + nome)` guarda as raízes que usam aquele nome. Buscar `pedro` lista todas.
- Busca por nome **exato normalizado**:
  - `pedro` acha `Pedro` e `pédro`;
  - prefixo (`ped`) fica fora da V1, porque o DHT só faz busca exata.
- `pedro#123456` vai direto ao resultado certo.
- **Ordem dos resultados:**
  1. quem já é contato ou quem você segue ("seguido por quem você segue" não dá: as listas de quem os outros
     seguem não são públicas);
  2. depois, os perfis atualizados mais recentemente.
- **Ao trocar de nome**, o celular publica a saída do índice antigo (registro assinado) e a entrada no novo.
- **Antispam:** cada entrada no índice exige a prova da tag (cara de gerar), com limite de 1.000 por nome em cada
  supernó.

### Fim do cartório da Fase 3
- O ADR 0015 (cartório, log de transparência, certificado de @) fica **substituído** pelo ADR 0021.
- **Supernó:** remover `registry/` (certificado, Merkle, `username.ts`) e as RPCs de username e busca antigas.
- **App:**
  - remover o certificado de @ do cartão e da identidade, o acompanhamento de tree head e o alerta de log
    reescrito;
  - a busca `@` passa a usar o índice do DHT.
- Não há usuários reais: os usernames de teste simplesmente deixam de existir. O cartão continua servindo para o
  chat (`.onion` e chave do aparelho).

---

## 4. Rede social no app

### 5a — Perfil
- Tela de criação:
  - nome, que mostra a tag depois de gerada, com uma barra de progresso da prova de trabalho;
  - nome de exibição, bio e foto (recortada para 512 px e comprimida no celular).
- Publica `profile`, `blob` (foto) e `name` nos K supernós.
- Mostra o perfil de outra pessoa pela busca ou pelo QR.
- O perfil público **não** mostra `.onion` nem contatos. Mostra o botão "Conversar", que faz o pedido de contato
  como hoje.

### 5b — Seguir
- "Seguir" é uma lista **local** (tabela `follows` no SQLite cifrado, migração v5), separada dos contatos do chat.
  Seguir não dá acesso ao endereço nem abre conversa.
- Ninguém publica quem segue. Não há contagem de seguidores, porque ela exigiria publicar o grafo social.
- **Para cada autor seguido:** raiz, um retrato do perfil (nome, tag, nome de exibição, foto, para mostrar offline)
  e o cursor do feed (`last_seq`, `last_hash`, usado na 5c).
- **Entrou:**
  - botão Seguir/Seguindo no perfil público;
  - tela "Seguindo" (atalho na aba Perfil; segurar o dedo num item deixa de seguir);
  - "· seguindo" e prioridade nos resultados da busca;
  - ler um perfil atualiza o retrato.
- **Backup:** a lista de quem você segue entra no backup cifrado de contatos (campo opcional `follows`) e volta ao
  restaurar a frase.

### 5c — Posts e feed
- Postar:
  1. grava a entrada no log local;
  2. assina e publica a `entry` e o novo `head` nos K;
  3. mostra o estado na UI ("publicado em 3/3 supernós").
- Feed:
  - junta as entradas de quem você segue, em ordem cronológica (`ts`);
  - atualiza ao abrir e por "puxar para baixo";
  - guarda localmente o que já baixou e funciona offline.
- Apagar: entrada `delete` + aviso "quem já viu pode ter guardado".
- Perfil de uma pessoa: lista os posts dela (log completo, paginado).

### 5d — Interações
- **Resposta:** é uma `entry` do **log de quem responde**, com `{kind: reply, to: hashDoPost, autorDoPost}`.
- **Curtida:** `entry {kind: like, to}` no log de quem curte.
- Índice `H("replies:" + hashDoPost)` nos K: guarda ponteiros (raiz e seq) para as respostas, cada um assinado por
  quem respondeu.
- Contagens são aproximadas, porque cada supernó só sabe o que recebeu. A UI mostra "≈".

### 5e — Moderação
- **No celular:** bloquear ou silenciar uma raiz (some do feed, da busca e das respostas) e filtrar palavras.
- **No supernó:** o operador pode recusar ou remover conteúdo dele (lista local de raízes ou hashes bloqueados). A
  rede continua funcionando pelos outros K e pela republicação do autor. Não existe moderação global, por design.
- **Denúncia:** fora da V1.

### 5f — Imagens em posts (opcional)
- Blob separado, comprimido (cerca de 1080 px e 200 KB), com até 4 por post, contado na cota do autor.
- Só entra se o teste do feed com texto mostrar que a latência e o espaço aguentam.

---

## 5. Backup nos K mais próximos (5.0b)
- O blob `obk1.…` (ADR 0019) passa a ser um registro em `H("backup:" + raiz)`, gravado nos K mais próximos.
- **Gravar:** registro assinado pela raiz, com `ts`. O supernó recusa um `ts` mais antigo, como hoje.
- **Ler:** anônimo pela chave. O conteúdo é cifrado e o AAD é amarrado à raiz, então quem pegar não abre.
- Mantém a regra do app de **nunca gravar antes de ler**, agora consultando os K e usando o `ts` mais novo.
- As RPCs `backup.put` e `backup.get` do supernó fixo saem quando a 5.0b estiver testada.
- O cartão mais recente (`card.get`, ADR 0019 item 3) vira o registro `card` em `H("card:" + raiz)`, pela mesma
  lógica. **Fica para depois** (a 5.0b só move o backup).

### O que entrou (5.0b)
- **App, nativo:** pacote `net/`
  - `Canon` e `NetRecords`: JSON canônico, registros assinados pela raiz e registro de supernó, conferidos byte a
    byte contra os vetores do TypeScript;
  - `NetClient`: sementes + cache dos supernós descobertos, busca Kademlia (α=3), gravação nos K e leitura da
    versão mais nova válida;
  - `TorNetTransport`: sessão anônima pelo SOCKS do Tor do app, uma conexão por supernó; se o prazo estoura, a
    conexão é derrubada.
- **Módulo:** `netSetSeeds`, `netStatus`, `netBackupPut` e `netBackupGet`.
- **App, JS:**
  - `supernode.ts` lê `expo.extra.supernode.seeds`; sem a lista, o supernó configurado é a semente;
  - `contactSync` grava o backup **na rede e no supernó fixo** durante a transição, e ao restaurar fica com o mais
    novo;
  - cada destino só é gravado se foi lido antes.
- **Supernó:** vetores novos (`net` em `protocol/test-vectors/v1.json`). O Banco geral do painel separa posts e
  backup, que têm responsáveis diferentes.

---

## 5b. Observador da rede (5.0c)
Painel **só leitura** para a rede de produção. Os supernós são de outras pessoas, então ele vê só o que qualquer
app vê: registros públicos de supernós e dados públicos assinados. Nada de admin remoto.

- **Programa próprio** (`npm run observador`) com Tor próprio. **Não é supernó**: não entra na rede e não guarda
  dados de ninguém.
- **Exploração lenta, em segundo plano, com orçamento fixo** (ex.: 1 busca por minuto): `net.seeds` e
  `net.find_node` por IDs aleatórios. O resultado vai para um cache local (SQLite) com "visto pela última vez".
- **Abrir o painel só lê o cache**, sem consultar a rede a cada abertura.
- **O que mostra:**
  - **Tamanho estimado da rede:** pela distância até os K mais próximos de IDs aleatórios. Com ~20 buscas, sai
    algo como "≈ 140 supernós".
  - **Supernós vistos:** "visto há X min", versão, nome. O teste de vida (desafio assinado) só acontece sob demanda
    ou num lote pequeno por ciclo.
  - **Divulgação de um supernó:** quantos da amostra o devolvem ao buscar o ID dele ("7 de 8 o conhecem"), e
    desde quando ele aparece.
  - **Saúde de um autor:** o mesmo `ler` do admin (cabeça nos 3 responsáveis, atrasados, corrente íntegra).
  - **Distribuição de versões** (`onyx-net/N`), útil para atualizações.
- **Opcional, a decidir:** `net.info` público em cada supernó, com números em faixas ("~1 dia no ar", "~40
  vizinhos", "~2 mil registros"), que o operador pode desligar.
- **Teste:** apontado para o cluster local, conferir que a estimativa bate com o número real e que a divulgação de
  um supernó novo aparece certa.
- **Implementado:** `src/observer/observer.ts`, `scripts/observer.ts` e `scripts/observer.html`
  (`npm run observador`, ou `-- --cluster`), em `http://localhost:7100`. Com 8 supernós reais no cluster, ele
  estimou ≈ 8 em 16 amostras. `net.info` continua a decidir.

## 6. Ferramentas de teste: cluster + painel

### Isolamento das instâncias
Cada supernó roda em uma pasta própria, com `DATA_DIR` e `PORT` já suportados em `src/config.ts`:
```
supernode/cluster/            (fora do git)
  sn1/  data/supernode.db  data/identity.json  data/tor/{data,hs,torrc}  log.txt  admin.json
  sn2/  ...
  sn7/  (o que entra depois)
```
- Cada instância tem processo Node, `tor.exe`, porta HTTP, porta SOCKS, banco, chave e `.onion` próprios.
- `admin.json` guarda a porta de administração e o token da instância. A porta escuta só em `127.0.0.1` e
  **nunca** fica exposta pelo `.onion`.
- Consumo estimado: cerca de 120 MB por instância, ou seja, menos de 1 GB para 7.

### Comandos (`npm run cluster -- …`)
| Comando | O que faz |
|---|---|
| `up 6` | Sobe sn1 a sn6. O sn1 é a semente padrão e os outros entram por ele (passam pelo join real) |
| `add [--via sn4]` | Sobe o próximo (sn7) entrando pela semente escolhida |
| `add --fake` | Teste negativo: join com `.onion` inexistente (deve ser recusado) |
| `add --flood 20` | Teste negativo: vários joins seguidos (deve bater no limite) |
| `stop sn3` / `start sn3` | Derruba ou religa um supernó (teste de queda e re-replicação) |
| `down` | Derruba todos |
| `reset` | Apaga a pasta `cluster/` (pede confirmação) |
| `status` | Tabela: quem está no ar, `.onion`, quem conhece quem, quem está em quarentena |
| `logs [snN]` | Acompanha o log ao vivo, de um supernó ou de todos com prefixo `[snN]` |
| `seeds` | Imprime o bloco para `app.json` (lista de sementes) |
| `snN <comando>` | Envia um comando de administração (tabela abaixo) |

### Comandos de administração (por supernó)
| Comando | Mostra |
|---|---|
| `peers` | Tabela de rotas: supernós conhecidos, estado (ativo/quarentena/caindo), último ping |
| `conectados` | Conexões abertas agora: supernós, apps com raiz (mailbox) e contagem de leituras anônimas (sem identificar) |
| `registros [tipo] [autor]` | O que ele guarda, por tipo e autor, com tamanho e cota usada |
| `posts <nome#tag ou raiz>` | Posts que ele guarda desse autor (head, seq, buracos) |
| `perfil <nome#tag ou raiz>` | Perfil guardado |
| `nomes <nome>` | Entradas do índice para esse nome |
| `responsavel <chave>` | Quais são os K supernós de uma chave, segundo a visão dele |
| `joins` | Histórico de pedidos de entrada: aceitos, recusados e motivo |
| `stats` | Disco, número de registros, cotas, uptime |

O painel e os comandos mostram **só o que qualquer operador de supernó consegue ver**. Assim eles servem também
para auditar que nada sensível fica guardado.

### Painel web (`npm run painel` → http://localhost:7000)
- Escuta só em `127.0.0.1`.
- Lê a pasta `cluster/` e mostra uma aba por supernó, com:
  - estado;
  - log ao vivo (SSE);
  - caixa de comando, com os mesmos comandos de administração;
  - tabelas de peers e registros.
- **Visão geral:** grafo de quem conhece quem e estado de cada supernó (ativo, quarentena, caído).
- Botões `up`, `add`, `stop` e `start` para cada supernó.

### Apontar o app para o cluster
- `npm run cluster -- seeds` imprime as sementes para `app/supernode.local.json → seeds` (arquivo local, fora do git). Depois é preciso
  reiniciar o Metro.
- O app guarda os supernós que descobrir. As sementes servem só para entrar na rede.

---

## 7. Roteiros de teste

### 5.0 — rede de supernós (PC, Tor real)
1. `npm run cluster -- up 6` e `npm run painel`. Espere cerca de 2 min para os `.onion` ficarem alcançáveis.
2. **Esperado:** todos conhecem todos (6/6 em `status`). No log de cada um aparece
   `join → checagem de volta ok → quarentena → aceito`.
3. Publique registros de teste: `npm run cluster -- sn2 teste-publicar 50` (registros assinados com uma raiz de
   teste).
4. `snN responsavel <chave>` dá a mesma resposta em todos, e cada registro está em exatamente 3 supernós.
5. **7º supernó:** `add --via sn4`.
   - **Esperado:**
     - pedido → checagem → quarentena (1 min) → aceito pelos 6, cada um checando por conta própria;
     - o sn7 recebe os registros pelos quais passou a responder (`sn7 registros`);
     - uma leitura feita pelo sn7 retorna dados publicados antes de ele existir.
6. **Negativos** (faça depois do 7º: o flood gasta o limite daquele supernó por 5 min):
   - `add --fake` → recusado ("checagem de volta falhou"); pelo Tor a recusa leva até ~1 min (o Tor tenta achar o
     `.onion` que não existe);
   - `add --flood 20` → até 10 passam pela checagem (e falham), o resto cai em "limite de entradas por janela".
     Anúncios recebidos na mesma janela também contam, então podem sobrar menos de 10.
7. **Queda:** `stop sn3`. Depois do prazo de teste (3 min), ele sai das tabelas e os registros dele voltam a ter 3
   cópias. `start sn3` → ele volta pelo join.
8. **Leitura anônima:** em `conectados`, as leituras aparecem só como contagem.

### 5.0b — backup na rede (celulares, APK novo)
Duas formas de rodar:
- **Simples:** só o supernó de sempre (`npm start` em `supernode/`). Ele vira uma rede de 1 supernó: o backup
  vai para ele pelos dois caminhos.
- **Rede de verdade:** `npm run cluster -- up 6`. Depois, `npm run cluster -- seeds` e copie a lista para
  `app/supernode.local.json → seeds` (arquivo local, fora do git), e reinicie o Metro.
  - O supernó de sempre continua sendo o da mailbox e do cartório, então deixe-o rodando também.
  - **Os celulares precisam alcançar os `.onion` do seu PC.** Pelo Tor isso funciona de qualquer rede.

Passos:
1. Instale o APK novo nos dois aparelhos e abra os dois.
2. **Esperado, no Diagnóstico**, cerca de 10 s depois de "pronto": `backup salvo na rede: snX, snY, snZ`.
3. No painel → **Banco geral**: uma linha "backup" para cada aparelho, nos 3 supernós de "deveria estar em",
   sem falta e sem sobra.
4. **Restaurar** (como na 4d): apague o app de A, reinstale e restaure a frase.
   - Esperado: `backup: N contato(s) restaurado(s) de rede (snX, snY, snZ)`.
5. **Com um responsável fora do ar:** derrube um dos 3 (`npm run cluster -- stop snY`) e repita o passo 4. O backup
   tem que vir dos outros 2.
6. Adicione ou remova um contato. Em ~10 s deve aparecer `backup salvo na rede…` de novo. No painel (supernó →
   Banco de dados → `dht_records`, filtro `backup`), a coluna `ver` (o `ts` do backup) muda nos 3.

### 5a a 5e
Os roteiros nos celulares serão escritos em cada etapa, como na Fase 4.

---

## 8. ADRs a escrever
| ADR | Assunto |
|---|---|
| 0020 | Rede de supernós: Kademlia, registros assinados, leitura anônima, entrada de supernó, regra "nada sensível no supernó" |
| 0021 | Nomes sem cartório: `nome#tag`, prova de trabalho, índice de nomes; substitui o 0015 |
| 0022 | Rede social pública: perfil, log encadeado, feed cronológico, interações, moderação local |

## 9. Ordem de trabalho
1. **5.0 (backend):**
   - transporte entre supernós (SOCKS) e handshake de supernó;
   - tabela Kademlia e `find_node`;
   - join completo;
   - armazenamento de registros, replicação e anti-entropia;
   - RPCs anônimas;
   - cluster, admin e painel.

   Testes automáticos em cada parte. Depois, o roteiro 5.0 no Tor com 6 + 1 supernós.
2. **5.0b:** cliente DHT no app (Kotlin, conexão anônima) + backup nos K. Precisa de APK.
3. **5.0c:** observador da rede (painel só leitura para produção).
4. **5a:** remover o cartório, criar perfil e `nome#tag`, prova de trabalho, busca. Precisa de APK.
5. **5b → 5c → 5d → 5e**, com teste nos dois celulares ao fim de cada etapa.
6. **(Pendente da Fase 4)** O APK com a correção do pedido de mailbox (HREQ) e o teste da 4b e da 4d podem ir junto
   com o primeiro APK da Fase 5.

---

## Pendências de desenvolvimento (levantadas em 2026-12-02)

Já feito nesse dia (commits `5773150` e `f5b3eb7`):
- fila de envio: o nativo só assina (`entrySign`) e o app publica em segundo plano;
- adiantamento com a rede ociosa;
- loaders por etapa, botão de curtir só com o círculo e marca provisória do app no lugar da foto;
- "Sem internet" no selo do nó, com a fila enviando quando a internet volta.

O que falta:

1. ~~**Documentar o que foi feito.**~~ Feito em 2026-12-04: ADR 0022 (seção 7: fila de envio, adiantamento,
   "Sem internet" e de onde vêm as interações) e `STATUS.md` atualizado.
2. **Posts mais antigos.** A primeira leitura de um autor traz só as 50 entradas mais recentes, e **curtidas e
   respostas contam nesse limite**: de quem curte muito, quase nenhum post entra.
   - Opção A: o supernó devolver só os posts ao montar a primeira página.
   - Opção B: o app pedir mais entradas, de 50 em 50, até ter N posts.
   - Falta também "carregar mais" ao rolar o perfil, lendo para trás a partir da entrada mais antiga que o app já
     tem (a corrente confere pelo `prev`).
3. **Desempenho do feed** (já previsto no ADR 0022): guardar quais são os K supernós de cada autor e pedir as cabeças
   de vários autores numa chamada (`log.head` em lote). Medir antes e depois com a skill `testar-app` (FEED-01).
4. **Registros órfãos no supernó.** A busca por `bruno` achou `bruno#046691`, do cluster antigo: o registro `name`
   sobreviveu (provavelmente no supernó de sempre, que entrou na rede nova), mas o `profile` não existe nos
   responsáveis.
   - O app já esconde esse resultado ("N nome(s) sem perfil válido").
   - Falta o supernó não guardar nem replicar um `name` sem o `profile` correspondente, ou apagá-lo depois de um
     prazo.
   - Para o ambiente de teste agora: limpar o banco do supernó de sempre (skill `limpar-ambiente-dev`).
5. **Investigar:**
   - **Contagem de respostas caiu de 3 para 2** no post do Bruno depois de reiniciar o app.
     - Pode ser contagem aproximada: um responsável sem um `ref`, já que o cache em memória zera ao reiniciar.
     - Ou um `ref` que não foi replicado.
     - Conferir com `npm run cluster -- snN …` em cada um dos 3 responsáveis por `refs:<hash>`.
   - **O feed levou 37 s uma vez** para aparecer ao voltar para o Início; nas repetições, 1,6 s. Suspeita: o JS
     ocupado relendo o log do Bruno (o cursor zerou ao seguir de novo) ou o adiantamento. Medir com o monitor de
     desempenho do menu de desenvolvimento.
6. **Pequenos ajustes de UX:**
   - a contagem de curtidas no card só aparece depois que o adiantamento lê o índice: logo ao abrir o app, os
     números ainda não aparecem;
   - no compose, o teclado do MIUI troca "QA" por "Qa" (autocorreção do teclado; avaliar `autoCorrect={false}`
     no campo do post).
7. ~~**Supernó em provedor externo**~~ Feito em 2026-12-04: `npm run create-supernode`, Dockerfile, `/health` e
   [supernode-deploy.md](supernode-deploy.md). O texto original: **(levantado em 2026-12-03):** qualquer pessoa deve conseguir gerar e rodar o
   próprio supernó a partir do código, sem o cluster local. Fazer uma imagem Docker do `supernode/` (Node + Tor,
   `data/` num volume, `.onion` e chaves gerados no primeiro start) e um passo a passo para VPS. A imagem pode ir
   junto nas releases do GitHub. Os clusters locais (`supernode/cluster/`) nunca vão para o git: têm chaves e
   `.onion` de cada nó.
8. **Avisos do React Compiler no lint (levantado em 2026-12-03):** o `eslint-config-expo` traz regras novas
   (`react-hooks/set-state-in-effect`, `refs`, `purity`, `preserve-manual-memoization`, `use-memo`) que o código
   anterior não segue em 24 lugares (telas de perfil, feed, busca, `profileStore`). Estão como aviso em
   `app/eslint.config.js` para não travar a pipeline. Corrigir aos poucos, testando no celular, e voltar a regra para
   erro.

## Mailbox distribuída (feita em 2026-12-04)
Implementada no [ADR 0023](decisions/0023-mailbox-na-rede.md), de forma mais simples que o plano abaixo: sessão
autenticada de sempre com cada um dos K (itens 2 e 4), retirada em todos os K com duplicatas descartadas no app (no
lugar dos recibos entre supernós do item 3), histórico de 15 dias dos K da própria caixa (no lugar do repasse do
item 5) e um lote de prekeys por supernó (item 7). O item 6 (tokens) não foi preciso: o depósito continua
autenticado. Plano original:
1. **Local:** a caixa de cada pessoa passa a ficar nos K supernós mais próximos de `H("mbox:" + raiz)`.
2. **Depósito replicado:** quem envia grava em pelo menos 2 dos K. O envelope continua cifrado (Signal + selo), e o
   supernó só vê destinatário, tamanho e hora.
3. **Retirada sem duplicar:**
   - o dono baixa de qualquer um dos K e envia um **recibo de retirada assinado**;
   - os K trocam esses recibos entre si e apagam a mensagem em todos;
   - o app já ignora duplicatas pelo id.
4. **Autenticação da retirada:** prova de posse da raiz, como hoje, mas válida em qualquer um dos K (desafio
   assinado). Isso evita que um supernó aprenda, pela conexão, mais do que já sabe.
5. **Migração quando a vizinhança muda:**
   - entrou um supernó mais próximo: os antigos repassam as caixas pendentes;
   - caiu um: os outros K re-replicam.
6. **Antiabuso:** cota e validade por caixa (como hoje, mas por supernó), e limite por remetente sem identificar o
   remetente (tokens de depósito, como na mailbox de amigos).
7. **Chaves Signal publicadas** (`keys.put/get`) vão junto, em `H("keys:" + raiz)`. O cuidado aqui é que uma
   prekey de uso único não pode ser entregue duas vezes por supernós diferentes: reservar por supernó ou usar só a
   last-resort.
8. **Compatibilidade:** durante a transição, o app deposita no supernó antigo e nos K.
