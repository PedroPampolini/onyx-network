---
name: limpar-ambiente-dev
description: Limpa/reseta o ambiente de desenvolvimento do Onyx — liberar @username, zerar o cartório do supernó, resetar o supernó inteiro, resetar identidade/dados nos celulares e apagar artefatos de build. Use quando o usuário pedir para "limpar o ambiente", "resetar usernames", "liberar meu @", "começar do zero" ou similar.
---

# Limpar o ambiente de desenvolvimento (Onyx)

Caminhos: app em `D:\Codigos\MyCodes\Onyx\Onyx`, supernó em `D:\Codigos\MyCodes\Onyx\Onyx-Backend`.

## Regras
- **Sempre confirmar com o usuário o nível de limpeza antes de apagar qualquer coisa.** Mostrar exatamente o que
  será apagado e o que deixa de funcionar.
- **Nunca apagar `Onyx-Backend/data/` inteira sem pedido explícito** (nível 3): ali ficam a chave do cartório e a
  chave do `.onion`.
- Antes de apagar arquivos do supernó, garantir que ele está parado (sem `node`/`tor.exe` do supernó rodando —
  conferir com `Get-Process tor, node` e encerrar só os processos cujo caminho é do `Onyx-Backend`).
- Ações no celular são feitas pelo usuário: explicar o passo a passo, não presumir que foram feitas.
- Isto é só para desenvolvimento. Em produção o `@username` é imutável por design (ADR 0015).

## Por que é preciso limpar em dois lugares
O `@username` vive em dois lugares:
1. **Supernó:** registro em `Onyx-Backend/data/supernode.db` (tabelas `usernames`, `log_entries`, `cards`).
2. **Celular:** o certificado fica salvo com a identidade (KeyVault, chave `identity_username_cert_v1`) e vai no
   cartão/QR. Contatos de outros celulares também guardam o `@username` (coluna `username` em `contacts`).

## Níveis

### Nível 1 — Liberar um username específico
**Ainda não existe comando dedicado.** Planejado (não implementado):
- supernó: `npm run admin -- liberar <nome>` (remove a linha de `usernames`; o log continua registrando a emissão
  antiga — é append-only e isso é o comportamento certo);
- app (só em build de desenvolvimento): botão "Esquecer meu @username" que apaga o certificado salvo.
Enquanto não existir, use o **Nível 2**. Se o usuário pedir, implementar esses dois itens primeiro e atualizar esta
skill.

### Nível 2 — Zerar o cartório (todos os usernames), mantendo `.onion` e chave
Mantém: `.onion` do supernó, chave do cartório, `app.json` (nada a reconfigurar).
1. Parar o supernó (Ctrl+C no terminal do `npm start`).
2. Apagar **somente** o banco:
   ```bash
   cd /d/Codigos/MyCodes/Onyx/Onyx-Backend
   rm -f data/supernode.db data/supernode.db-wal data/supernode.db-shm
   ```
3. `npm start` (o banco é recriado vazio).
4. **Todos os celulares que já usaram o supernó** (mesmo sem `@username`): **Perfil → Apagar identidade** e
   restaurar pela frase (Nível 4a). Motivos:
   - o celular continua exibindo/enviando o certificado antigo (assinado pela mesma chave do cartório);
   - o app guarda o último *tree head* do log e, com o banco zerado, detecta (corretamente) um **log reescrito** e
     mostra "ALERTA DE SEGURANÇA". Apagar a identidade também esquece esse acompanhamento
     (`forgetRegistryTracking`).
5. Contatos que guardaram o `@` antigo: ele é atualizado quando a pessoa se conectar de novo com um cartão novo; para
   limpar na hora, apagar o contato e adicionar de novo.

### Nível 3 — Resetar o supernó inteiro (novo `.onion` e nova chave do cartório)
Consequência: **todos os certificados emitidos deixam de valer** e o `app.json` precisa ser atualizado.
1. Parar o supernó.
2. `rm -rf data/` em `Onyx-Backend` (mantém `tor-bin/`, não precisa rodar `setup:tor` de novo).
3. `npm start` → copiar o bloco impresso `{ onion, registryKey }` para `app/app.json → expo.extra.supernode`.
4. Reiniciar o Metro (`npm start` em `app/`) — mudança no `app.json` não exige APK novo, mas exige reiniciar o
   Metro e recarregar o app.
5. Celulares: Nível 4a (ou 4b).
6. Atualizar a data/valores mencionados em `docs/fase-3.md` ("Como rodar o supernó").

### Nível 4 — Celular
- **4a. Apagar identidade (mantém o app):** Perfil → Apagar identidade deste aparelho → criar ou restaurar pela
  frase. Apaga: chaves de identidade, certificado de `@username`, contatos, histórico, estado Signal (E2EE).
  Mantém: chave do `.onion` do aparelho (o endereço continua o mesmo) e a chave do banco cifrado.
- **4b. Zerar tudo do app:** Configurações do Android → Apps → Onyx → Armazenamento → Limpar dados (ou desinstalar
  e instalar o APK de novo). Apaga também o `.onion` do aparelho. Contatos nos outros celulares ficam com o
  endereço antigo até reescanear o QR.

### Nível 5 — Artefatos de build (PC)
Seguro a qualquer momento (tudo é regenerável):
```bash
cd /d/Codigos/MyCodes/Onyx/Onyx/app
(cd android 2>/dev/null && ./gradlew.bat --stop)   # libera a pasta
cd /d/Codigos/MyCodes/Onyx/Onyx                      # sair da pasta antes de apagar ("busy")
rm -rf app/android app/modules/onyx-tor/android/build app/modules/onyx-tor/android/.gradle
rm -rf "$TEMP/onyx-export"
```
Opcional: `app/.expo/` (tipos de rota e cache do Metro; regenerados ao rodar `npm start`).

## Depois de limpar
- Rodar `npm test` no supernó e conferir que ele sobe (`npm start` → "supernó pronto").
- Relatar ao usuário o que foi apagado, o que foi mantido e quais passos ficam para ele fazer nos celulares.
