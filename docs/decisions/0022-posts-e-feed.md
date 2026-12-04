# 0022 — Posts e feed: log encadeado por autor, feed cronológico, seguir local

- **Status:** aceita (2026-12-02)
- **Contexto:** Fases 5b e 5c ([fase-5.md](../fase-5.md)). Tudo é público na V1, o feed é só cronológico, e nenhum
  supernó pode saber quem segue quem.

## Decisão

### 1. Seguir (5b)
- Lista **local** (`follows` no SQLite cifrado). **Não é publicada**: nenhum supernó, nem a pessoa seguida, sabe quem
  segue quem.
- Sem contagem de seguidores, porque ela exigiria publicar o grafo social.
- Seguir é separado dos contatos do chat: não entrega o endereço e não abre conversa.
- Entra no backup cifrado (campo opcional `follows`) e volta ao restaurar a frase.

### 2. Log do autor (5c)
- Usa os registros `entry` e `head` do [ADR 0020](0020-rede-de-supernos.md). Cada post é uma entrada
  `{seq, prev, kind: post, text}`, e apagar é uma entrada `{kind: delete, target}`.
- **Quem assina:** o nativo, com a raiz. O estado (`seq` e hash da última entrada) fica no KeyVault.
- **Aparelho novo ou restaurado:** continua da cabeça que está na rede.
  - Se nenhum supernó responder, **falha em vez de recomeçar do #1**. Recomeçar criaria um "garfo": duas entradas
    diferentes com o mesmo número.
  - **Risco residual:** se os 3 responsáveis estiverem fora e a busca chegar a supernós vizinhos que ainda não têm a
    cabeça, a resposta parece "nunca postou". Isso só acontece logo depois de restaurar a frase, com os
    responsáveis caídos. O supernó recusaria a entrada conflitante (`conflito`), e o caso fica registrado para
    tratar com o observador e a republicação.
- **O estado avança antes de publicar.** O app guarda a entrada assinada e, ao ficar "pronto", **republica** as
  próprias entradas com uma cabeça nova. Isso mantém as réplicas e cobre publicações que falharam (o post aparece
  como "aguardando rede").
- **Depois de restaurar a frase**, o app baixa o próprio log (até 1.000 entradas) para mostrar e republicar.

### 3. Leitura e feed
- `logRead(autor, desde, hashConhecido, máximo)` no nativo:
  1. pega a cabeça mais nova entre os K responsáveis;
  2. baixa as entradas por número, de quem tem a cabeça mais nova primeiro (se um faltar ou mentir, outro cobre);
  3. confere a corrente de trás para frente.
- **Na leitura incremental**, a primeira entrada nova precisa apontar para o hash que o app já tinha. Se não
  apontar, é recusada com "o log do autor mudou o passado".
- **Na primeira leitura de um autor**, só as 50 entradas mais recentes.
- **Feed:** os meus posts mais os de quem eu sigo, por data, sem algoritmo.
  - Puxar para baixo lê o que há de novo de cada seguido, 3 por vez.
  - O app também atualiza ao ficar pronto.
  - Cada seguido guarda um cursor (`last_seq`, `last_hash`).
- **Perfil de quem eu não sigo:** os posts recentes são lidos direto da rede e guardados em cache, mas não entram no
  feed.
- **Apagar:**
  - some daqui, do feed de quem segue (na próxima leitura) e dos supernós;
  - a UI avisa que quem já viu pode ter guardado uma cópia.

### 4. Telas
- **Início:** abas "Seguindo" (inclui os meus) e "Meus posts", com puxar para atualizar.
- **Publicar:** até 2.000 caracteres; exige perfil público.
- **Perfil público:** botão Seguir/Seguindo e lista de posts.
- **Seguindo:** tela própria, com atalho na aba Perfil.

### 5. Interações (5d)
- **Resposta e curtida são entradas no log de QUEM interage:**
  - `{kind: reply, text, to, to_author}`;
  - `{kind: like, to, to_author}`.

  O dono do post não controla nem consegue apagar.
- **Índice do post:** um registro `ref` fica em `refs:<hash do post>`, nos K responsáveis por essa chave.
  - Formato: `{to, to_author, kind, seq, hash, text?, active}`, assinado por quem interagiu.
  - Uma referência por (autor, seq); o `ts` maior substitui.
  - A resposta leva o próprio texto, então abrir a conversa é uma leitura só, e não uma por pessoa que respondeu.
  - Máximo de 5.000 interações por post em cada supernó.
- **Desfazer** (descurtir ou apagar uma resposta): entrada `delete` no meu log mais um `ref` com `active:false`.
- **A republicação reconstrói os `ref` a partir do meu log** (ativos, ou inativos se apagados depois), então o índice
  nunca fica para trás.
- **Contagens aproximadas (≈):** cada supernó só sabe o que recebeu. As curtidas contam pessoas distintas. As
  interações minhas que ainda não chegaram à rede entram pelo cache local.
- **Telas:**
  - curtir/descurtir e "responder / ver conversa" no card do post;
  - tela de conversa (`/post/[autor]/[hash]`) com o post, ≈ curtidas, as respostas e um campo para responder;
  - apagar a própria resposta.
- **O feed continua só com posts.** Respostas aparecem na conversa do post.

### 6. Moderação (5e)
Não existe moderação global, por desenho: não há autoridade central, e o autor continua nos outros supernós e
republica.

**Pessoal (no celular, privada):**
- **Silenciar alguém:** some do feed, da busca e das respostas. O perfil ainda abre, com aviso e posts ocultos.
- **Filtro de palavras:** sem acento e sem diferenciar maiúsculas; vale para posts e respostas.
- Contatos bloqueados no chat também somem da parte social.
- Tudo fica no `kv-store` do aparelho. Ninguém fica sabendo, e **não entra no backup** (é por aparelho).
- Tela "Silenciados e filtros", com atalho na aba Perfil.

**Do operador (no supernó dele):**
- Admin `bloquear <autor> [motivo]`, `desbloquear` e `bloqueados`.
- O supernó apaga o que tem do autor e recusa o que chegar dele. Na replicação, nem pede os registros dele aos
  vizinhos.
- Vale só naquele supernó.
- **Denúncia:** fora da V1.

### 7. Fila de envio, adiantamento e "Sem internet" (2026-12-02)
**Fila de envio.** Publicar não espera a rede:
- o nativo só **assina** a entrada (`entrySign`) e ela é gravada no banco local como não publicada. O post, a
  curtida ou a resposta aparecem na hora, com o selo "aguardando rede";
- o app publica as pendentes em segundo plano com `logRepublish` (entradas + cabeça nova + os `ref` das interações),
  uma publicação por vez;
- se falhar, tenta de novo em 10 s, 30 s, 1 min, 2 min e depois a cada 5 min (`features/feed/sendQueue.ts`), com
  contagem regressiva na tela;
- um "desfazer" (descurtir, apagar resposta) leva junto a entrada desfeita, para o índice do post receber o `ref`
  inativo;
- APK antigo, sem `entrySign`: publica na hora, como antes.

**"Sem internet".** O Tor não avisa quando o celular perde a rede, então o nativo repassa o estado de conexão do
Android (`isOnline` e o evento `onConnectivity`, em `features/net/connectivity.ts`):
- o selo do nó mostra "Sem internet" em vez de "Nó ativo";
- a fila não gasta tentativas sem internet e envia assim que a conexão volta, sem esperar o intervalo.

**Adiantamento** (`features/net/activity.ts` e `features/feed/prefetch.ts`). O Tor é lento, então o app usa o tempo
em que a rede está parada:
- o que a pessoa está esperando (abrir perfil, buscar, abrir conversa) tem prioridade, e o adiantamento fica parado
  enquanto houver algo assim em curso;
- uma tarefa adiantada por vez, só com o nó pronto e a rede ociosa há ~1,5 s, numa fila de até 40 (sem repetir a
  mesma chave; o que está na tela passa na frente);
- adianta o índice de interações e o perfil/foto dos autores dos posts na tela e dos próximos;
- com a tela do feed aberta, atualiza o feed a cada ~3 min (o "puxar para atualizar" conta como atualização).

**De onde vêm as interações de um post:** as **minhas** vêm do meu log local (fonte da verdade, inclusive as que
ainda estão na fila); as **dos outros** vêm do índice na rede (cache).

## Consequências
- **Não existe "descobrir".** Sem algoritmo e sem lista pública, só se acha gente pela busca por nome ou pelo QR.
- **Repostar não entrou** (fica para depois, se fizer sentido).
- **Imagens em post ficam para a 5f, opcional.**
- **Custo de rede:** atualizar o feed faz uma busca e uma leitura por pessoa seguida, pelo Tor. Com muitas pessoas
  seguidas, isso fica lento. O adiantamento esconde parte disso; falta otimizar com cache dos K por autor e `log.head`
  em lote.
- **Publicar sem rede funciona**, mas quem segue só vê o post quando a fila conseguir enviar.
