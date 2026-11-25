# Fase 3 — Username e descoberta

Decisões: [ADR 0015](decisions/0015-username-cartorio.md), [0014](decisions/0014-supernode-dev-local.md).

## O que entrou
**Supernó (`../Onyx-Backend`, Node + TypeScript)**
- `npm run setup:tor` baixa o Tor Expert Bundle oficial (confere SHA-256); `npm start` sobe Tor + servidor.
- `.onion` fixo (chave em `data/tor/hs`); porta local automática; o Tor fecha sozinho se o supernó morrer.
- Mesmo handshake dos celulares; cartório de `@username`; log de transparência (Merkle); busca.
- 16 testes (`npm test`), incluindo handshake real por WebSocket.
- `TOR_MODE=external` + `PORT` fixa já previstos para Docker.

**App**
- Tela **Seu @username** (Perfil ou aviso em Conversas): minúsculas automáticas ao digitar, checagem ao vivo,
  confirmação de que é permanente.
- **Buscar**: `@nome` → mostra nome, `@username` verificado e impressão digital → Adicionar / Abrir conversa.
  Com o supernó offline, sugere o QR.
- **QR / cartão** carrega o certificado do username; contatos mostram `@username` verificado (lista e chat).
- Recuperação automática do username depois de restaurar a frase.
- **Busca local** (offline): trecho do nome ou do `@` entre os seus contatos, enquanto digita.
- **Busca exata em cascata:** contato salvo → cache (24 h encontrado / 10 min não encontrado, banco cifrado) →
  supernó → cache vencido se o supernó falhar ("pode estar desatualizado"). Botão "Atualizar" força o supernó.
- **Remover contato** (lixeira no chat ou toque longo na lista): apaga contato e histórico neste aparelho.
- **Bloqueados:** bloquear pede confirmação; Perfil → Contatos bloqueados → Desbloquear (sem "Remover" ali: remover desfaria o bloqueio). Bloquear não avisa a
  pessoa (ela vê "entregue"); mensagens dela são descartadas sem salvar.
- **Consistência do log:** o app detecta se o cartório reescreveu o log e mostra alerta de segurança.
- Kotlin: certificado + prova de inclusão + prova de consistência; 5 testes de interoperabilidade com os vetores do
  supernó (total 26 testes). Supernó: 18 testes.

## Como rodar o supernó
```bash
cd ../Onyx-Backend
npm install          # 1ª vez
npm run setup:tor    # 1ª vez (baixa o Tor ~ 20 MB)
npm start
```
Ele imprime o `.onion` e a chave do cartório. Esses valores já estão em `app/app.json → expo.extra.supernode`
(gerados em 2026-11-24). **Se apagar `Onyx-Backend/data/`, o `.onion` e a chave mudam** — atualize o `app.json` e
reinicie o Metro.

## Roteiro de teste
1. Suba o supernó (`npm start`) e espere "supernó pronto".
2. Instale o APK novo nos dois aparelhos (build com `sendFrame`/certificados).
3. Aparelho A: Conversas → "Escolher @username" → digite com maiúsculas (devem virar minúsculas) → veja
   "Disponível" → Registrar → confirme. A primeira conexão ao supernó pode levar de 10 a 60 s.
4. Aparelho B: tente registrar o **mesmo** nome (deve dar "já está em uso"); registre outro.
5. B: Buscar → `@nome_de_A` → Adicionar → conversar.
6. Pare o supernó (Ctrl+C). A e B continuam conversando; B consegue adicionar A pelo **QR** (com `@username`
   verificado mesmo offline); Buscar mostra "supernó offline".
7. Perfil mostra `@username` como permanente; Meu cartão mostra o `@`.

## Pendências
- **Busca indexada** (prefixo, nome, outros atributos) — ver [roadmap](roadmap.md#busca-de-usuários-indexada-futuro).
- Fofoca de tree heads entre aparelhos (detectar cartório que mostra logs diferentes para pessoas diferentes).
- Prova de trabalho / limites antiabuso mais fortes no registro.
- Docker Compose do supernó (estrutura pronta: `TOR_MODE=external`).
