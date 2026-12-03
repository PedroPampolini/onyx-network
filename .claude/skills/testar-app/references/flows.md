# Catálogo de fluxos do Onyx (testar-app)

Base: [docs/testes-pendentes.md](../../../../docs/testes-pendentes.md). Os textos entre aspas são os alvos de `tap` e
`wait`. Confira no código antes de rodar: o app muda e este catálogo pode estar atrasado.

**Legenda**
- **R** = só leitura.
- **P** = publica algo na rede (ver "Efeitos que não se desfazem" no SKILL.md).
- **Explícito** = só roda se o usuário pedir esse fluxo.
- **2 celulares** = precisa do outro aparelho (`ONYX_SERIAL`) ou de outra pessoa na rede.

## NODE-01 · O nó fica pronto (R)
- Abrir o app → aba Início mostra "Nó ativo" (`wait --timeout 180`).
- Erro: com o celular sem rede (`network off`), aparece "Nó offline" ou um estado de conexão. Religue a rede com
  `network on` no mesmo caso e espere "Nó ativo" voltar.

## PERFIL-01 · Meu perfil público (R)
- Aba "Perfil" → aparecem `nome#tag` e a impressão digital. Sem foto, aparece a marca do app (confira por
  `screenshot`).
- Toque em "Perfil de …" ou no cabeçalho para abrir o perfil público:
  - o loader de etapas ("Procurando os supernós…") aparece e some;
  - aparecem "Posts", depois "Nenhum post." ou a lista. **Nunca** os dois ao mesmo tempo que o loader.

## PERFIL-02 · Editar nome de exibição e bio (P, restaura)
- Anote o nome de exibição e a bio originais.
- "Editar perfil público" → mude a bio para `QA-bio HHMM` → "Publicar perfil" → espere a bio nova no perfil.
- Cleanup: volte a bio original e publique de novo.
- **Não mexa no nome de usuário**, porque isso pede uma tag nova.

## BUSCA-01 · Buscar por nome (R)
- Aba "Buscar" → digite um nome que exista na rede (o do próprio usuário, ou um que ele indicar) → toque em "Buscar".
  - Durante a busca, o loader mostra `Procurando "<nome>" nos supernós…`.
  - Depois aparece "Na rede · N", com `nome#tag`.
- Toque num resultado: abre o perfil.
- Erros:
  - nome com 1–2 letras → "Nome: pelo menos 3 caracteres";
  - nome inexistente (`qazxqazx`) → `Ninguém com o nome "qazxqazx"`.

## BUSCA-02 · Contato na busca abre o perfil (R; precisa de um contato)
- Digite parte do nome de um contato → aparece a seção "Seus contatos" → toque no contato.
- Esperado: abre o **perfil** (`/u/...`), não o chat.
- Sem perfil público, a tela mostra o nome do contato e o botão "Abrir conversa".

## SEGUIR-01 · Seguir e deixar de seguir (P local, restaura)
- No perfil de alguém (pela busca), toque em "Seguir" → o botão vira "Seguindo".
- Aba Perfil → "Seguindo · N" aumenta em 1 → a pessoa aparece na lista.
- Cleanup: segure o dedo na pessoa (`tap --long`) → "Deixar de seguir" → N volta ao valor original. Se ela já era
  seguida antes do teste, faça na ordem inversa.

## FEED-01 · Puxar para atualizar (R)
- Aba Início → "Seguindo" → `swipe 540 700 540 1700 --ms 400`.
  - Durante a leitura aparece "lendo posts novos · X de N pessoa(s)".
  - No fim aparece "N post(s) novo(s)", "Nada novo" ou "Não deu para atualizar: …".
- **Anote o tempo** (`wait --any`). É a métrica do "tempo do feed" no ADR 0022.
- "Meus posts" lista só os meus.
- Role até o fim com mais de 20 posts: aparece "mais posts" e a lista cresce.

## POST-01 · Publicar e apagar um post (P)
- Aba "Publicar" → digite `QA-post HHMMSS` em "O que você quer contar?" → "Publicar".
  - Volta para Início na hora: com a fila de envio (APK novo), em menos de 3 s.
  - O post aparece com "na fila" ou "enviando…" e depois "assinado" (`wait --text "assinado" --timeout 180`).
  - No APK antigo, o botão fica em "Assinando…" até publicar. Registre o tempo.
- Erro: o botão "Publicar" fica desabilitado com o texto vazio.
- Cleanup: no card do post, "Apagar" → confirme "Apagar" → o post some de "Meus posts".
- Efeito colateral: +2 entradas no log (o post e o apagamento).

## POST-02 · Abrir o post tocando no texto (R)
- No feed, toque no **texto** de um post. Abre a tela "Post", com o card, "Respostas · N" e o campo "Responder…".
- Com o índice ainda em busca, aparecem os três pontinhos com "buscando" ou "atualizando", num lugar pequeno, sem
  tomar a tela.
- Tocar no nome do autor abre o perfil, não o post.

## CURTIR-01 · Curtir e descurtir (P)
- Num post, toque em "Curtir" → vira "Curtido" com o coração preenchido numa pílula clara (confira por
  `screenshot`). Se o post já tiver curtidas, aparece "· N".
- Toque de novo → volta para "Curtir".
- Com a fila: "N item(ns) na fila de envio" aparece no Início e some depois de publicar.
- Cleanup: deixe como estava. Efeito colateral: +2 entradas no log.

## RESP-01 · Responder e apagar a resposta (P)
- Abra um post → "Responder…" → `QA-resp HHMMSS` → "Responder".
  - A resposta aparece na lista na hora, com "enviando…", e depois com o horário.
  - O nome e a foto do autor da resposta aparecem. **Nunca** "…" ou "?" parados por mais de 60 s.
- Cleanup: "Apagar" na resposta → confirme → ela some.

## MOD-01 · Silenciar e reativar (local, restaura; precisa de outra pessoa)
- Perfil de alguém → "Silenciar" → aparece o aviso "Silenciado por você".
  - Os posts dela somem do feed.
  - Na busca, ela vira "1 resultado(s) oculto(s)".
- Cleanup: Perfil → "Silenciados e filtros" → "Reativar".

## MOD-02 · Filtro de palavras (local, restaura)
- "Silenciados e filtros" → `qa-filtro` em "palavra ou expressão" → "Adicionar".
- Se houver um post `QA-...` com essa palavra, ele some do feed.
- Cleanup: "Remover" na palavra.

## CHAT-01 · Conversa: tocar no nome abre o perfil (R; precisa de um contato)
- Aba "Mensagens" → abra uma conversa → toque no nome ou na foto do topo ("Perfil de …") → abre o perfil.
- "Voltar" retorna à conversa.
- Mandar mensagem é **P e irreversível**: só se o usuário pedir.

## REDE-01 · Fila de envio sem rede (P; precisa do APK com `entrySign`)
1. `network off`.
2. Publique `QA-offline HHMMSS`. O post aparece na hora com "na fila" ou "aguardando rede", e o Início mostra
   "item(ns) na fila de envio · nova tentativa em …".
3. `network on`.
4. Espere "Nó ativo" e depois "assinado" (`--timeout 300`; o tempo entre tentativas chega a 5 min). Tocar no aviso
   da fila tenta na hora.
5. Cleanup: apague o post.

## Só com pedido explícito
- **RESTAURAR-01:** "Apagar identidade deste aparelho" e restaurar pela frase. Destrutivo, e as palavras são segredo:
  o usuário digita as palavras, e a skill nunca as lê nem fotografa.
- **TAG-01:** gerar a tag de um nome de usuário novo. Leva minutos e muda a busca. Útil para medir o tempo no Redmi.
- **FOTO-01:** trocar a foto do perfil (`push-image` + seletor de fotos). Restaure a foto original depois, ou remova
  a nova se não havia foto.
