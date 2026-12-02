# 0015 — @username: cartório, log de transparência e cartão com tudo

**Status:** substituída por [0021](0021-nome-tag-sem-cartorio.md) em 2026-12-02 (o cartório foi removido) · era: aceita · 2026-11-24 · detalha [0003](0003-identidade-e-usernames.md)

## Decisões do proprietário
- `@username` globalmente único, **imutável**, **sem diferenciar maiúsculas**: tudo vira minúsculo, inclusive
  **enquanto o usuário digita** (o campo só aceita `a-z`, `0-9` e `_`, até 20 caracteres).
- O **QR code continua** e passa a levar **tudo** para adicionar a pessoa sem o supernó: nome, `@username` (com o
  certificado), `.onion`, chaves de identidade e de aparelho.

## Regras do nome
`^[a-z0-9_]{3,20}$`, só ASCII (sem letras de outros alfabetos que pareçam iguais), lista de reservados
(admin, onyx, suporte, sistema, …). Mesma regra no supernó (`registry/username.ts`) e no app (`sanitizeUsernameInput`).

## Certificado
- Emitido pelo **cartório** = supernó. A chave raiz do supernó é a chave do cartório.
- `onyxu1:` + base64url(JSON `{v, u, root, ts, idx, reg, sig}`); assinatura sobre `onyx-uname-v1|u|root|ts|idx`.
- A chave do cartório vem **embutida no app** (`app.json → expo.extra.supernode.registryKey`), então o certificado
  é verificado **offline** — ao escanear um QR, mesmo com o supernó desligado.

## Cartão (QR) com username
- Campo opcional `uc` no cartão (`onyx1:`), **fora** da assinatura do cartão: o certificado já é assinado pelo
  cartório e precisa citar a mesma raiz. Cartões antigos (sem `uc`) continuam válidos; apps antigos ignoram o campo.
- O app só mostra o `@username` de um contato se o certificado for válido **e** da mesma identidade.

## Log de transparência
- Cada registro é uma folha de uma árvore de Merkle (RFC 6962/9162). O supernó devolve prova de inclusão + *signed
  tree head* (`onyx-sth-v1|size|root|ts`).
- O app **recusa** registro/busca cuja prova não confere (`verifyUsernameInLog`, em Kotlin).
- **Consistência entre tree heads:** o app guarda o maior tree head que já viu (por chave de cartório) e, a cada
  tree head novo, pede `log.consistency` e verifica (Kotlin, RFC 9162 §2.1.4.2) que o log novo é extensão do antigo.
  Se falhar, grava um **alerta de segurança** persistente e passa a recusar respostas de username desse cartório
  (conversas e QR continuam funcionando). "Apagar identidade" esquece esse acompanhamento (necessário no
  desenvolvimento ao zerar o banco do supernó — ver skill `limpar-ambiente-dev`).
- Limitação: o app só compara com o que ele mesmo viu. Detectar um cartório que mostra logs diferentes para pessoas
  diferentes exige trocar tree heads entre aparelhos (fofoca) — futuro.

## Protocolo app ↔ supernó
Mesmo handshake dos celulares (o supernó é sempre o lado que recebe). Depois, RPC por frames crus (sem E2EE — o
supernó não participa de conversas):
`{"t":"rpc","rid","op","args"}` → `{"t":"rpc-r","rid","ok","result"|"error"}`.
Operações: `uname.check`, `uname.register` (para a raiz autenticada), `uname.lookup` (certificado + último cartão
conhecido da pessoa; busca **exata**), `uname.mine` (recuperar após restaurar a frase), `log.sth`,
`log.consistency {first, second}`. Limite: 30 RPC/min por conexão.

## Cache de buscas no app
Tabela `lookup_cache` no banco cifrado; só guarda resultados já verificados. Validade: **24 h** para encontrado (o
vínculo @nome → identidade é imutável; só o cartão/`.onion` envelhece), **10 min** para não encontrado. Com o
supernó offline, usa entrada vencida marcada como possivelmente desatualizada — **exceto** se houver alerta de
segurança do log. Cartões do cache são reverificados (assinatura) a cada uso. Apagar identidade limpa o cache.

## Interoperabilidade
`protocol/test-vectors/v1.json` é gerado pelo supernó (`npm run vectors`) e conferido pelo Kotlin
(`ProtocolVectorsTest`): cartão, handshake, certificado, Merkle e tree head produzem os mesmos bytes nas duas
linguagens.

## Consequências
- Registrar nome **exige** o supernó online; buscar também. Adicionar por QR e conversar, não.
- Quem registrou mas nunca conectou depois não aparece na busca com cartão (o supernó guarda o último cartão de cada
  identidade ao autenticar). A busca avisa e sugere o QR.
- Restaurar a frase em outro aparelho recupera o certificado automaticamente quando o supernó estiver online.
- Perder a chave do supernó (`Onyx-Backend/data/identity.json`) = perder o cartório. **Fazer backup do `data/`.**
