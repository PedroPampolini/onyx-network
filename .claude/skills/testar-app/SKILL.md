---
name: testar-app
description: Testa o app Onyx de ponta a ponta no celular Android físico via ADB + UIAutomator, simulando um usuário real (toques, digitação, rolagem, esperas pela rede Tor) e gerando um test-report.html com resultados e métricas. Use quando o usuário pedir para testar, validar, conferir ou "rodar no celular" um fluxo do app (ex.: "/testar-app curtir e responder", "testa o feed no celular", "roda os testes E2E") ou todos os fluxos (só "/testar-app"). Não serve para testes unitários (Kotlin/npm test).
---

# Testar o Onyx no celular

Você vai usar o Onyx no celular físico conectado por ADB como uma pessoa usaria: ler a tela, tocar, digitar, rolar e
esperar a rede responder. Depois vai relatar o que funcionou e o que quebrou. O objetivo é achar o que os testes
automáticos não pegam: tela que não reage, texto errado, carregamento eterno, estado que não persiste, crash.

Portada da skill do MatchMyPet. No Onyx **não há login nem servidor central**: a identidade é a frase de 24 palavras
e tudo passa pelo Tor e pelos supernós.

```
T="python .claude/skills/testar-app/scripts/onyx_test.py"
```

`$T -h` lista os comandos: `preflight`, `dump`, `tap`, `type`, `scroll`, `swipe`, `key`, `hide-keyboard`, `wait`,
`screenshot`, `launch`, `deeplink`, `background`, `network`, `push-image`, `cleanup-images`. Para registrar a
execução: `run-start`, `plan`, `status`, `flow-start`, `case`, `note`, `cleanup`, `flow-end`, `env-error`, `run-end`.

## Regras que não mudam

1. **Só celular físico e só o app `app.onyx.mobile`.**
   - O helper recusa ações com outro app na frente.
   - São exceções as telas de sistema que o próprio app abre: seletor de fotos e diálogos de permissão.
   - Com os dois celulares ligados (A = S24+, B = Redmi), escolha o aparelho com `ONYX_SERIAL=<serial>`. O serial
     aparece em `adb devices`.
2. **A frase de 24 palavras é segredo.**
   - Nunca tire screenshot, `dump` gravado ou `note` da tela que mostra as palavras.
   - Nunca escreva as palavras no chat nem no relatório.
3. **Nunca "Apagar identidade", nunca limpar os dados do app e nunca restaurar a frase** sem o usuário pedir
   explicitamente esse fluxo. Isso apaga contatos, conversas e chaves do aparelho.
4. **Não mude o nome de usuário.** A tag nova leva minutos de prova de trabalho e muda como a pessoa é achada.
   Nome de exibição e bio podem mudar, desde que voltem ao original.
5. **Esperas adaptativas, mas pensando no Tor.**
   - Depois de cada ação, use `wait` pelo que deve aparecer. Não use pausa fixa.
   - Telas locais respondem em 1 a 3 s.
   - O que vai à rede (buscar, abrir perfil, puxar o feed, respostas) leva de 5 a 60 s pelo Tor. Para essas, use
     `--timeout 180`.
   - Passou disso: o caso **falhou**. Anote o tempo, porque ele é métrica para o ADR 0022.
6. **Falha do app ≠ problema de ambiente.** Não são bugs do app:
   - celular desconectado ou tela bloqueada;
   - Metro parado;
   - supernó ou cluster desligado (o app fica em "Nó offline" ou "conectando…").

   Nesses casos, pare e avise (ver [Parar e avisar](#parar-e-avisar)).
7. **No PC, só leitura.**
   - Pode conferir o resultado na rede com comandos do cluster que só leem: `npm run cluster -- status`,
     `snN ler <chave>`, `snN posts <chave>`, `snN nomes <nome>`.
   - **Nunca** rode `teste-post`, `teste-perfil`, `teste-apagar`, `bloquear`, `reset` ou `down` sem o usuário pedir.
     Isso publica ou apaga coisas na rede que ele está usando.

## Antes de tudo

1. `$T preflight` confere:
   - o celular (autorizado, tela acesa e desbloqueada);
   - o app instalado e a injeção de toques (no Xiaomi exige "Depuração USB (configurações de segurança)");
   - o Metro (no build de desenvolvimento, já roda `adb reverse tcp:8081`).

   Se `ok` vier `false` (saída 2), mostre os `problems` e **não continue**.
2. Confira a rede no PC: `cd ../Onyx-Backend && npm run cluster -- status`. Os nós precisam estar "rodando" e com
   vizinhos ativos. Se o cluster estiver parado, é problema de ambiente: avise.
3. `$T launch` e espere o app ficar pronto: `wait --text "Nó ativo" --timeout 180` na aba Início.
4. Anote o estado inicial:
   - nome de exibição e bio (aba Perfil);
   - quantos você segue ("Seguindo · N");
   - quem está silenciado e as palavras filtradas ("Silenciados e filtros").

   Procure sobras de execuções interrompidas: posts que começam com `QA-` em "Meus posts" e palavras `qa-` no filtro.
   Se achar, limpe e registre com `note`.

## Os dois modos

**`/testar-app <fluxo>`:**
1. Ache o fluxo no [catálogo](references/flows.md).
2. Leia as telas envolvidas (`app/src/app/...`) e o store (`app/src/features/...`).
3. Monte os casos a partir do código:
   - sucesso: o caminho completo;
   - erro: validações, cancelar no meio, sem rede.
   - Os textos esperados também vêm do código.
4. `$T run-start --mode fluxo --request "<pedido>"` e depois `plan` com esse fluxo.

**`/testar-app` (todos):**
1. Todos os fluxos do catálogo, exceto os marcados como "só com pedido explícito".
2. Mostre a lista numerada ao usuário, com os requisitos de cada um (ex.: precisa de outra pessoa na busca, precisa
   do APK com a fila de envio).
3. `run-start --mode completo` e `plan --json '[...]'`.
4. Ordem:
   1. NODE-01, porque sem o nó pronto nada vale;
   2. os de só leitura;
   3. os que publicam e desfazem;
   4. REDE-01 (sem rede) por último.
5. Depois de cada `flow-end`, repasse o checklist ao usuário numa mensagem curta.

### Efeitos que não se desfazem
No Onyx, **o log de cada pessoa só cresce**:
- Apagar um post publica uma entrada "apagado" com o número antigo, e o post some, mas a numeração não volta.
- Descurtir é uma entrada nova.
- Mensagens de chat enviadas não voltam.

Antes de começar um plano que publica (POST, CURTIR, RESP, CHAT), avise isso e peça **uma** confirmação. Registre em
`cleanup --side-effect` (ex.: "log #12–#15: post QA publicado e apagado").

## Como interagir com a tela

```
$T dump                                   # elementos: #índice, classe, texto/desc, centro, flags
$T tap --text "Publicar"                  # texto parcial, sem diferenciar maiúsculas; --exact, --nth N
$T tap --desc "Voltar"                    # ícones têm accessibilityLabel → aparece como desc
$T tap --index 12                         # pelo índice do último dump
$T type "QA-teste 1432" --into "O que você quer contar?"
$T hide-keyboard
$T scroll down
$T swipe 540 700 540 1600 --ms 400        # puxar para atualizar (feed)
$T wait --text "assinado" --timeout 180
$T wait --any "post(s) novo(s)|Nada novo|Não deu para atualizar" --timeout 180
$T wait --gone "Buscando" --timeout 180
$T screenshot "curtida"                   # para o que é visual (coração preenchido, loader, foto)
$T launch --restart                       # fecha e abre (o nó do Tor reinicia: espere "Nó ativo")
$T background --seconds 5
$T network off / $T network on            # derruba e religa Wi-Fi + dados; só com cabo USB
$T deeplink "u/<chave>"                   # onyx://u/<chave> abre um perfil direto
```

Dicas:
- **Os alvos são os textos da UI.** Pegue-os do código com `grep` nas telas em vez de adivinhar. Os ícones têm
  `accessibilityLabel`: "Voltar", "Buscar", "Curtir", "Descurtir", "Ver conversa e responder", "Perfil de <nome>".
- **`input text` só digita ASCII.** Use textos sem acento, como `QA-post 1432`.
- Depois de algo que vai à rede, use `wait --any` com o sucesso **e** com os erros. Exemplos de erro: "Não foi
  possível buscar", "Perfil não encontrado", "Não deu para".
- `wait` não rola a tela. Para itens abaixo da dobra (ex.: "Silenciados e filtros" no Perfil), espere o topo
  carregar, faça `dump` e use `scroll down` se precisar.
- **Visual:** a árvore de UI não mostra cor, animação nem imagem. Para o coração preenchido, os anéis de
  carregamento, a foto e a marca do app no lugar da foto, use `screenshot` e olhe a imagem (Read).
- Saídas do helper:
  - `3` = timeout (o app não respondeu): falha;
  - `4` = app fora do foco (possível crash): confira com `dump` e volte com `launch`;
  - `2` = problema de ambiente.

## Registrar cada fluxo

```
$T flow-start CURTIR-01 "Curtir e descurtir" --baseline "post QA-... sem curtida minha"
$T case "Curtir marca 'Curtido'" --kind success --status passed
$T case "Descurtir volta para 'Curtir'" --kind success --status failed \
   --step "tocar em Curtido" --expected "botão volta para 'Curtir'" --observed "ficou 'Curtido' após 60 s" \
   --suspect "app/src/features/feed/PostCard.tsx (LikeButton)"
$T cleanup --status ok --note "curtida desfeita" --side-effect "log: +2 entradas (curtir/descurtir)"
$T flow-end
```

- Em `failed`, preencha `--step`, `--expected`, `--observed` e, se o código deixar claro, `--suspect`. O screenshot
  sai automaticamente.
- `blocked`: o caso dependia de algo externo, como outra pessoa na rede, os 2 celulares ou o APK novo.
- `skipped`: deixado de fora de propósito.
- Uma falha não encerra o fluxo: volte a um estado conhecido e siga. O cleanup continua obrigatório.

## Isolamento
- Tudo que o teste cria começa com `QA-`: posts, respostas e palavras do filtro (`qa-...`).
- Apague o que criou: posts, respostas e palavras do filtro. Desfaça curtidas, silenciamentos e "seguir".
- Volte o nome de exibição e a bio para o original.
- O cleanup só é `ok` depois de você **ver na tela** o estado original.

## Parar e avisar
Pare quando o helper sair com 2, ou quando:
- o nó não ficar pronto em 3 min;
- o cluster estiver parado;
- o Metro cair;
- o celular bloquear.

Passos:
1. `$T env-error "<o que houve>"`.
2. Faça o cleanup do fluxo atual, se der.
3. `$T run-end`, que gera o relatório parcial.
4. Diga ao usuário o que ele precisa fazer e quais fluxos ficaram de fora.

## Relatório
`$T run-end` gera `test-reports/<data_hora>/test-report.html`, com `results.json` e `screenshots/`. A pasta
`test-reports/` fica fora do git. O relatório traz:
- duração e ambiente (celular, versão do app, branch e commit);
- aprovados e falhos por fluxo, com a cobertura de casos de sucesso e de erro;
- tempo de resposta (média, p95, máximo) e as 10 esperas mais lentas, que no Onyx mostram onde o Tor pesa;
- crashes e erros JS do logcat;
- o que ficou diferente (efeitos colaterais).

Ao terminar, responda com:
- o checklist final;
- as falhas, uma linha cada, com o arquivo suspeito;
- as esperas mais lentas;
- o caminho do relatório.
