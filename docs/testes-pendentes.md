# Testes pendentes (para fazer nos celulares)

Atualizado em 2026-12-04. Aparelhos: **A = S24+** e **B = Redmi Note 8 Pro**. Os itens são marcados aqui conforme
forem testados.

## Antes de começar
- [ ] **Instalar o APK de desenvolvimento novo** nos dois aparelhos. Build `f213df5a`, disparado em 2026-12-04 a
  partir da `main` (commit `a6ca727`: fila de envio, "Sem internet", ícone novo):
  https://expo.dev/accounts/pedromendicino/projects/onyx/builds/f213df5a-dc88-4440-923d-7ae64f5a589a
  - Os builds `7ceb92cd` (sem o "Sem internet"), `a37f6e98` e `100cbff2` estão **desatualizados**.
  - Ele instala por cima do build de desenvolvimento anterior sem perder dados (mesma assinatura do EAS). **Não**
    instala por cima do APK da release do GitHub (assinatura diferente).
- [ ] **Começar do zero nos dois:** Configurações → Apps → Onyx → Armazenamento → Limpar dados.
  - O `@username` não existe mais (ADR 0021).
  - Anote as 24 palavras de A, que vão ser usadas no teste 2.
- [ ] **Supernós:** o da Raspberry Pi (`oracle-vps1`, sempre ligado) e, se quiser, o do PC (`cd supernode && npm
  start`). Os dois estão nas sementes do `app.json`. Desde o ADR 0023 não existe supernó principal: mailbox, backup e
  perfis ficam nos supernós responsáveis de cada pessoa (numa rede de 2, os dois).
- [ ] **No PC:** Metro rodando (`cd app && npx expo start`). As sementes do cluster local ficam em
  `app/supernode.local.json` (fora do git); sem esse arquivo, o app usa só o supernó do `app.json`.
- [ ] Nos dois aparelhos: criar identidade, adicionar um ao outro pelo QR e trocar uma mensagem de cada lado.

## Ordem sugerida (2 celulares, 2026-12-04)
1. **"Sem internet"** (seção 11): rápido, só num aparelho.
2. **Seção 1** (mailbox de amigos): com os dois recém-criados.
3. **Seção 4** (perfil e tag nos dois), anotando o **tempo da tag no Redmi**; a foto grande (seção 9) entra aqui.
4. **Seções 5 a 7** (seguir, posts, interações), agora **cruzadas**: B curte e responde um post de A, e A vê ≈ 1
   curtida e a resposta nos próprios posts (e vice-versa).
5. **Seções 2 e 3** (restaurar a frase em A e backup na rede): por último, porque restaurar apaga o aparelho.
6. **Paginação do feed** (seção 11), se der tempo: precisa de mais de 20 posts.

Se algo falhar: tire print do **Diagnóstico** dos dois aparelhos (ou copie o log) e me mande junto com o passo em
que falhou.

## Teste com UM celular só
Os "outros usuários" são **autores de teste dos supernós**: o admin publica perfil e posts deles na rede, e o
celular busca, segue, lê, curte, responde e silencia como faria com uma pessoa de verdade.

**Preparação (PC):**
1. `cd supernode && npm start` (o supernó de sempre: mailbox e backup antigo) e, em outro terminal,
   `npm run cluster -- up 6`. Espere todos ficarem verdes no `npm run painel` (~3 min).
2. Rode `npm run cluster -- seeds`, coloque a lista em `app/supernode.local.json → seeds` (arquivo local, fora do git) e reinicie o
   Metro (`npx expo start`).
3. Crie 2 "pessoas" de teste (a tag é gerada no PC, leva alguns segundos):
   ```
   npm run cluster -- sn2 teste-perfil 1 ana Ana Teste
   npm run cluster -- sn2 teste-perfil 2 bruno Bruno Teste
   npm run cluster -- sn2 teste-post 1 primeiro post da Ana
   npm run cluster -- sn2 teste-post 2 oi, aqui é o Bruno
   ```
   Para publicar mais posts depois, repita `teste-post` (depois que o celular segue, puxar para atualizar traz os
   novos).

**O que dá para testar (seções abaixo):**
- **3 (backup):** restaurando a frase no mesmo celular.
- **4 (perfil e tag):** tudo, **inclusive o tempo da tag no Redmi** e a foto grande. Na busca, `ana` e `bruno`
  aparecem. "Conversar" com um autor de teste deve dar "ainda não publicou o endereço" (esperado: eles não têm
  cartão, porque não são aparelhos).
- **5 (seguir):** seguir Ana e Bruno, ver a lista e restaurar a frase.
- **6 (feed):**
  - os posts de Ana e Bruno chegam ao puxar para atualizar, e só os novos depois de mais um `teste-post`;
  - os seus posts, apagar, "aguardando rede" (pare o cluster todo com `npm run cluster -- down` e publique) e
    restaurar continuando a numeração.
- **7 (interações):** curtir e responder posts da Ana. A sua resposta aparece na conversa, e
  `npm run cluster -- sn2 ler <sua chave>` mostra `[curtiu …]` e `[resposta a …]` no seu log.
- **8 (moderação):** silenciar Bruno (some do feed e da busca), filtro de palavras e o bloqueio do operador
  (`snN bloquear <chave da Ana>`; a chave aparece em `npm run cluster -- sn2 teste-autores`).
- **9 (lacunas):** feed pelo Tor e tempo do feed.

**O que precisa de 2 celulares (fica para depois):**
- seção 1 (mailbox de amigos);
- na seção 2, o outro aparelho mandar mensagem para o restaurado;
- "Conversar" levando a um chat de verdade;
- ver no seu aparelho a curtida e a resposta feitas por outra pessoa nos SEUS posts.

## 1. Mailbox de amigos (4b), incluindo a correção do "aguardando B"
Roteiro completo: [fase-4.md → Roteiro de teste (4b)](fase-4.md#roteiro-de-teste-4b).
- [ ] Os dois com "Guardar para amigos" e "Usar amigos" ligados (é o padrão).
- [ ] **O bug de antes:** A ficava em "aguardando resposta de B" para sempre.
  - Esperado agora: em até ~3 min, **os dois** mostram o outro como mailbox ativa.
  - Se B ainda estava publicando o endereço de mailbox quando o pedido chegou, B responde assim que ficar pronto.
    No Diagnóstico de B aparece "pedido de mailbox de … aguardando o endereço de mailbox ficar pronto" e depois
    "caixa de mailbox concedida".
- [ ] **Offline pelo amigo:**
  1. Pare o supernó (Ctrl+C) e feche o app em B.
  2. Mande mensagem de A: ela deve ficar "guardada para entrega" no amigo.
  - Para guardar no amigo é preciso um terceiro aparelho. Com só dois, confira pelo menos que o pedido e a
    concessão funcionam nos dois sentidos.
- [ ] **Reciprocidade:** em B, desligue "Guardar para amigos". "Usar amigos" deve desligar junto (fica cinza), e
  A deve receber a recusa "reciprocidade…".

## 2. Restaurar a frase (4d): mesmo endereço e contatos de volta
Roteiro completo: [fase-4.md → Roteiro de teste (4d)](fase-4.md#roteiro-de-teste-4d--restaurar).
- [ ] Com A e B conversando, em A: Limpar dados → abrir → **Restaurar** com as 24 palavras.
- [ ] Esperado em A, até ~1 min depois de "pronto": "backup: N contato(s) restaurado(s) de …", e os contatos
  aparecem. As conversas antigas não voltam, e isso é esperado.
- [ ] B manda mensagem para A e **ela chega**, porque o endereço de A continua o mesmo.
- [ ] A manda para B, e em B aparece o aviso de **número de segurança alterado** (esperado: chaves novas).
- [ ] (Depois da seção 4) gerar a tag do mesmo nome de usuário em A dá a **mesma tag** de antes.

## 3. Backup na rede de supernós (5.0b)
Roteiro completo: [fase-5.md → 5.0b](fase-5.md#50b--backup-na-rede-celulares-apk-novo).
- [ ] **Modo simples** (só o supernó de sempre, que vira uma rede de 1):
  - no Diagnóstico, cerca de 10 s depois de "pronto", aparece `backup salvo na rede: <nome do supernó>`;
  - o teste 2 (restaurar) deve mostrar "restaurado(s) de rede (…)".
- [ ] **Rede de verdade** (opcional, mais demorado):
  1. `npm run cluster -- up 6` e espere todos ficarem verdes no painel (`npm run painel`).
  2. `npm run cluster -- seeds` → copie a lista para `app/supernode.local.json → seeds` (arquivo local, fora do git) e reinicie o
     Metro (mantenha o supernó de sempre rodando também).
  3. No Diagnóstico: `backup salvo na rede: snX, snY, snZ`.
  4. Painel → **Banco geral**: uma linha "backup" por aparelho, nos 3 de "deveria estar em", sem falta nem sobra.
  5. Derrube um dos 3 (`npm run cluster -- stop snY`) e restaure a frase em A: os contatos têm que voltar dos
     outros 2.

## 4. Perfil público e nome#tag (5a)
Precisa do APK com a 5a.
- [ ] **Tag:** em A, Perfil → **Criar perfil público** → escolha o **nome de usuário** → **Gerar a tag de …**.
  - Anote quanto tempo levou e quantas tentativas fez (aparece na tela). Isso calibra a dificuldade.
  - **Meta:** 30–60 s no Redmi, **em média**. É um sorteio: às vezes leva 3–5× a média (no PC, uma levou 1 s e
    outra 19 s). Se demorar muito mais que isso, ou se a média ficar alta, me avise com os números.
  - Faça o mesmo em B.
- [ ] **Perfil:** preencha nome de exibição, bio e foto, e publique.
  - Esperado no Diagnóstico: `perfil publicado: nome#123456 em …`.
  - A aba Perfil mostra `nome#tag` e a foto.
- [ ] **Busca:** em B, aba Buscar → digite o nome de A **com acento ou maiúscula** (ex.: `Pédro`) → buscar.
  - A aparece com foto e `nome#tag`.
  - Toque: abre o perfil (foto, bio, impressão digital).
- [ ] **Conversar pela busca:**
  1. Remova A dos contatos de B (lixeira).
  2. Busque A de novo → **Conversar**.
  3. Deve abrir o chat. A mensagem chega em A como pedido de mensagem.
- [ ] **Nome repetido:**
  1. Em B, edite o perfil e use **o mesmo nome** de A.
  2. Busque esse nome: aparecem os dois, com tags diferentes. Nenhum dos dois é marcado como "repetido", porque as
     tags são diferentes.
- [ ] **Trocar de nome de usuário (tag v2):**
  1. Em A, mude o nome de usuário. A tela avisa que a tag vai mudar e pede **Gerar a tag de …** de novo (~1 min).
  2. Publique.
  3. Busque o nome antigo: A não aparece mais.
  4. Busque o novo: aparece **com outra tag**.
  5. Os contatos e as conversas continuam iguais.
- [ ] **Nome de exibição:** mude só o nome de exibição e publique. Não pede tag nova, e o chat de B passa a mostrar o
  nome novo depois da próxima conexão.
- [ ] **Restaurar a frase (com a 4d):** depois de restaurar A, gerar a tag **do mesmo nome de usuário** dá a **mesma
  tag**. A aba Perfil volta a mostrar o perfil depois de publicar de novo.
- [ ] **Painel, com o cluster:**
  - `npm run cluster -- sn2 teste-perfil 1 pedro Pedro Teste`, depois `sn5 nomes pedro`;
  - no Banco geral, as linhas de perfil/nome aparecem nos responsáveis.

## 5. Seguir (5b)
- [ ] Em B, busque A → abra o perfil → **Seguir**. O botão vira "Seguindo".
- [ ] Aba Perfil → **Seguindo · 1** → A aparece com foto e `nome#tag`. Tocar abre o perfil.
- [ ] Na busca, A aparece com "· seguindo".
- [ ] Segure o dedo em A na lista Seguindo → **Deixar de seguir**. Siga de novo.
- [ ] **Restaurar a frase em B:** a lista Seguindo volta (diagnóstico: `backup: voltou a seguir 1 perfil(is)`).
- [ ] A não fica sabendo que B o segue: nada muda em A.

## 6. Posts e feed (5c)
- [ ] Em A, aba **Publicar** → escreva um post → Publicar. Esperado:
  - volta para o Início;
  - o post aparece em "Seguindo" e em "Meus posts", com o selo "assinado";
  - no Diagnóstico: `post #1 publicado em …`.
- [ ] Em B (que segue A), Início → **puxe para baixo**. O post de A aparece, com "1 post(s) novo(s)".
- [ ] A publica mais 2. Em B, puxe de novo: chegam só os 2 novos, e o feed fica em ordem de data.
- [ ] **Apagar:** em A, toque em "Apagar" num post → confirme. Some do perfil de A. Em B, puxe para baixo: some do
  feed também.
- [ ] **Perfil de quem não segue:** em B, deixe de seguir A e abra o perfil de A pela busca. Os posts aparecem na
  lista do perfil, mas não no feed.
- [ ] **Sem rede:** pare o supernó e publique em A. O post aparece com "aguardando rede". Suba o supernó e reabra o
  app: o post vira "assinado" (republicação).
- [ ] **Restaurar a frase em A:** "Meus posts" volta (diagnóstico: `posts: N post(s) meus recuperados da rede`). Um
  post novo continua a numeração (#4, #5…) em vez de recomeçar do #1.

## 7. Respostas e curtidas (5d)
- [ ] Em B, no feed, toque no **coração** de um post de A. Ele fica marcado. Toque de novo: desmarca.
- [ ] Em B, toque no **balão** → abre a conversa → escreva uma resposta → Responder. A resposta aparece na lista.
- [ ] Em A, abra o mesmo post (Meus posts → balão). Aparecem **≈ 1 curtida** (se B deixou curtido) e a resposta de B.
- [ ] Em B, apague a própria resposta (Apagar → confirmar). Em A, reabra a conversa: a resposta sumiu.
- [ ] Painel (com o cluster): `npm run cluster -- snN ler <chave de B>` mostra as entradas `[curtiu …]` e
  `[resposta a …]` no log de B.

## 8. Moderação (5e)
- [ ] Em B, abra o perfil de A → **Silenciar**. Os posts de A somem do feed de B, A some da busca (aparece "1
  resultado(s) oculto(s)") e as respostas de A nas conversas ficam ocultas. **A não percebe nada.**
- [ ] Aba Perfil → **Silenciados e filtros** → **Reativar** A. Tudo volta.
- [ ] Adicione uma palavra ao filtro (ex.: uma palavra de um post de A). O post some do feed. Remova a palavra e ele
  volta.
- [ ] **Operador (PC, com o cluster):**
  1. `npm run cluster -- snN bloquear <chave de A> spam` num dos responsáveis de A;
  2. `snN posts <A>` fica vazio nesse supernó, mas o feed de B continua funcionando pelos outros 2;
  3. `snN bloqueados` lista A;
  4. `snN desbloquear <A>` desfaz.

## 9. Lacunas: o que nenhum teste automático cobre
- [ ] **Telas em geral:** não há teste automático de JS. Ao seguir as seções acima, anote qualquer tela quebrada,
  texto cortado, botão que não responde ou travamento (com print).
- [ ] **Feed com a rede de vários supernós (pelo Tor de verdade):**
  1. Suba o cluster: `npm run cluster -- up 6`.
  2. Rode `npm run cluster -- seeds` e coloque a lista em `app/supernode.local.json → seeds` (arquivo local, fora do git). Reinicie o
     Metro e mantenha o supernó de sempre rodando.
  3. Repita as seções 4, 6 e 7 (perfil, posts, interações).
  4. Com o painel aberto, confira no Banco geral que perfil, nome, posts e interações estão nos 3 responsáveis.
  5. Derrube um responsável (`npm run cluster -- stop snN`) e confirme que o feed e a busca continuam funcionando.
- [ ] **Tempo do feed pelo Tor:** com B seguindo 2–3 pessoas, puxe para atualizar e anote quanto leva (com o
  supernó de sempre e com o cluster). Se passar de ~30 s, me avise: a otimização já está prevista no ADR 0022 (cache
  dos K por autor e cabeças em lote).
- [ ] **Foto grande:** no perfil, escolha uma foto original da câmera (vários MB). Esperado:
  - a tela de recorte aparece e a foto publica sem erro;
  - a foto aparece nítida no perfil e na busca do outro aparelho;
  - se der "a foto ficou grande demais mesmo comprimida", anote o tamanho da original.
- [ ] **APK antigo × APK novo (baixa prioridade):** com um aparelho no APK novo e o outro num build antigo, chat e
  mailbox continuam funcionando; o antigo só não vê perfil, posts nem busca.

## 11. Feito em 2026-12-02 (skill `testar-app`, Redmi) e o que falta

Relatórios: `test-reports/2026-12-02_22-00-03/` e `test-reports/2026-12-02_23-25-36/` (fora do git).

**Passou** (1 celular, cluster de 6 + supernó de sempre):
- busca:
  - inclusive `BRUNO` em maiúsculas;
  - "Nome: pelo menos 3 caracteres";
  - "Ninguém com o nome…";
  - contato na busca abre o perfil;
- perfil próprio e de outros;
- seguir e deixar de seguir, inclusive o toque longo com Cancelar;
- feed: puxar para atualizar (~6 s para 2 pessoas), "Meus posts", abrir o post tocando no texto;
- publicar e apagar post;
- curtir e descurtir;
- responder e apagar resposta;
- silenciar e reativar;
- filtro de palavras;
- editar a bio;
- no chat, tocar no nome abre o perfil;
- **fila de envio sem rede (REDE-01, APK `7ceb92cd`, commit `5773150`):**
  - o post aparece na hora;
  - falha em ~37 s e mostra "aguardando rede";
  - com a rede de volta, envia sozinho em ~25 s.

**Falta testar:**
- [ ] **APK novo com o "Sem internet"** (commit `f5b3eb7`, build `f213df5a`). Com a rede desligada (modo avião):
  - o selo mostra "Sem internet";
  - a fila diz "sem internet: vai assim que a conexão voltar";
  - ao religar, envia em uns 3 s, sem esperar o intervalo;
  - a contagem regressiva ("nova tentativa em 9 s… 8 s…") já funciona pelo Metro.
- [ ] **Seções 1, 2 e 3** (mailbox de amigos, restaurar a frase, backup na rede): precisam dos 2 celulares, e
  restaurar apaga o aparelho.
- [ ] **Interação cruzada:** A curte e responde um post de B, e B vê ≈ 1 curtida e a resposta nos próprios posts.
- [ ] **Tempo da tag no Redmi** (seção 4): calibra a dificuldade.
- [ ] **Paginação do feed** ("mais posts" ao rolar): precisa de mais de 20 posts no feed.
- [ ] **Foto grande** (seção 9).

Pendências de código vistas nos testes (contagem de respostas 3→2, feed com 37 s uma vez, órfãos na busca): em
[fase-5.md → Pendências de desenvolvimento](fase-5.md#pendências-de-desenvolvimento-levantadas-em-2026-12-02).

## 12. Feito em 2026-12-04 (2 celulares, APKs `f213df5a` e `b9e3eb0b`)
Passou, segundo o teste do proprietário: o roteiro com os dois celulares (mailbox de amigos, perfil e tag, seguir,
posts e interações cruzadas, backup e restaurar a frase) e a **paginação do feed**.
- Achado: ao restaurar a frase, o perfil público e o `nome#tag` não voltavam. Corrigido na PR #2 (tela "Recuperando
  sua conta" + `recoverMyProfile`) e conferido no APK `b9e3eb0b`.
- Ainda sem número anotado: o tempo da tag no Redmi e a foto grande.

## 13. Mailbox na rede (ADR 0023) — precisa de APK novo
Preparação: APK de desenvolvimento novo nos dois aparelhos, supernó da Pi no ar e, para os passos 1 a 3, também o do
PC (rede de 2). No **Diagnóstico**, depois de "pronto", deve aparecer `25 pacote(s) de chaves publicados em <supernó>`
para cada supernó (pode levar alguns minutos).
1. [ ] **Mensagem para quem está offline:** feche o Onyx em B (ou modo avião). A manda uma mensagem.
   - Esperado em A, depois de ~2 min (3 tentativas diretas): "guardada · em 2 supernós".
   - No Diagnóstico de A: `mensagem … guardada (em 2 supernós: …)`.
   - Abra B: a mensagem chega em até ~1 min, **uma vez só** (veio dos 2 supernós; a cópia repetida é descartada).
   - A passa a mostrar "entregue".
2. [ ] **Conversa iniciada com quem está offline** (sem sessão cifrada ainda): com B offline, A abre o perfil
   público de B (busca por nome) → "Conversar" → manda uma mensagem.
   - Esperado em A: "sessão criada pela rede (<supernó>)" no Diagnóstico e "guardada · em 2 supernós".
   - B abre e recebe.
3. [ ] **Um supernó fora do ar:** pare o supernó do PC (Ctrl+C). Repita o passo 1.
   - Esperado: "guardada · em 1 supernó", e B recebe normalmente.
4. [ ] **Só a Pi:** com o PC desligado o tempo todo, repita os passos 1 e 3 do roteiro de mailbox de amigos
   (seção 1). Nada deve depender do PC.
5. [ ] **Restaurar a frase** (seção 2), com o PC desligado: os contatos voltam pelo backup na rede (Pi).

Se algo falhar, mande o Diagnóstico dos dois aparelhos. Pelo admin do supernó dá para ver as caixas:
`docker compose exec supernode npm run admin -- status`.

## 10. Só no PC (quando quiser)
- [ ] Rede de supernós pelo Tor com 6 + 1: [fase-5.md → 7. Roteiros de teste → 5.0](fase-5.md#50--rede-de-supernós-pc-tor-real).
- [ ] Painel: Banco geral, banco por supernó, apagar supernó, resetar cluster, publicar post, apagar post, "ler log".
- [ ] Observador (5.0c): com o cluster no ar, `npm run observador -- --cluster` → http://localhost:7100.
  - a estimativa fica perto do número real de supernós;
  - "divulgação" de um supernó recém-adicionado vai de poucos para todos em ~2 min;
  - "testar" um supernó derrubado mostra "NÃO respondeu".
