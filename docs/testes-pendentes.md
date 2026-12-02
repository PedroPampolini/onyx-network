# Testes pendentes (para fazer nos celulares)

Atualizado em 2026-12-02. Aparelhos: **A = S24+** e **B = Redmi Note 8 Pro**. Os itens são marcados aqui conforme
forem testados.

## Antes de começar
- [ ] **Instalar o APK** do build `100cbff2` nos dois aparelhos:
  https://expo.dev/accounts/pedromendicino/projects/onyx/builds/100cbff2-4a69-4c8b-8720-dd49f55c64b3
  - Esse APK tem tudo que ainda não foi testado: a correção do pedido de mailbox (HREQ), a restauração com o
    mesmo `.onion` (4d) e o backup na rede (5.0b).
- [ ] **Começar do zero nos dois:** Configurações → Apps → Onyx → Armazenamento → Limpar dados.
  - O supernó foi zerado, então os `@username` antigos não existem mais.
  - Anote as 24 palavras de A, que vão ser usadas no teste 2.
- [ ] **No PC:** `cd Onyx-Backend && npm start` (o supernó de sempre: mailbox, cartório e backup).
- [ ] **No PC:** Metro rodando (`cd app && npx expo start`).
- [ ] Nos dois aparelhos: criar identidade, registrar `@username`, adicionar um ao outro e trocar uma mensagem de
  cada lado.

Se algo falhar: tire print do **Diagnóstico** dos dois aparelhos (ou copie o log) e me mande junto com o passo em
que falhou.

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
- [ ] O `@username` de A continua o mesmo.

## 3. Backup na rede de supernós (5.0b)
Roteiro completo: [fase-5.md → 5.0b](fase-5.md#50b--backup-na-rede-celulares-apk-novo).
- [ ] **Modo simples** (só o supernó de sempre, que vira uma rede de 1):
  - no Diagnóstico, cerca de 10 s depois de "pronto", aparece `backup salvo na rede: <nome do supernó>`;
  - o teste 2 (restaurar) deve mostrar "restaurado(s) de rede (…)".
- [ ] **Rede de verdade** (opcional, mais demorado):
  1. `npm run cluster -- up 6` e espere todos ficarem verdes no painel (`npm run painel`).
  2. `npm run cluster -- seeds` → copie a lista para `app/app.json → expo.extra.supernode.seeds` e reinicie o
     Metro (mantenha o supernó de sempre rodando também).
  3. No Diagnóstico: `backup salvo na rede: snX, snY, snZ`.
  4. Painel → **Banco geral**: uma linha "backup" por aparelho, nos 3 de "deveria estar em", sem falta nem sobra.
  5. Derrube um dos 3 (`npm run cluster -- stop snY`) e restaure a frase em A: os contatos têm que voltar dos
     outros 2.

## 4. Só no PC (quando quiser)
- [ ] Rede de supernós pelo Tor com 6 + 1: [fase-5.md → 7. Roteiros de teste → 5.0](fase-5.md#50--rede-de-supernós-pc-tor-real).
- [ ] Painel: Banco geral, banco por supernó, apagar supernó, resetar cluster, publicar post, apagar post, "ler log".
- [ ] Observador (5.0c): com o cluster no ar, `npm run observador -- --cluster` → http://localhost:7100.
  - a estimativa fica perto do número real de supernós;
  - "divulgação" de um supernó recém-adicionado vai de poucos para todos em ~2 min;
  - "testar" um supernó derrubado mostra "NÃO respondeu".
