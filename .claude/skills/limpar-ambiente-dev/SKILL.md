---
name: limpar-ambiente-dev
description: Limpa/reseta o ambiente de desenvolvimento do Onyx — zerar os dados do supernó (perfis, nomes, mailbox, backups), resetar o supernó inteiro, resetar o cluster local, resetar identidade/dados nos celulares e apagar artefatos de build. Use quando o usuário pedir para "limpar o ambiente", "resetar o supernó", "zerar perfis/nomes", "começar do zero" ou similar.
---

# Limpar o ambiente de desenvolvimento (Onyx)

Caminhos: app em `D:\Codigos\MyCodes\Onyx\Onyx`, supernó em `D:\Codigos\MyCodes\Onyx\Onyx-Backend`.

## Regras
- **Sempre confirmar com o usuário o nível de limpeza antes de apagar qualquer coisa.** Mostrar exatamente o que
  será apagado e o que deixa de funcionar.
- **Nunca apagar `Onyx-Backend/data/` inteira sem pedido explícito** (nível 3): ali ficam a chave e o `.onion` do
  supernó que o `app.json` usa.
- Antes de apagar arquivos do supernó, garantir que ele está parado. Conferir com `Get-Process tor, node` e encerrar
  só os processos cujo caminho é do `Onyx-Backend`. **O Windows reaproveita PIDs**: nunca matar por PID antigo sem
  conferir.
- Ações no celular são feitas pelo usuário: explicar o passo a passo, não presumir que foram feitas.

## Onde ficam os dados (desde a Fase 5, ADR 0020/0021)
- **Não existe mais cartório nem `@username`** (ADR 0021). O nome é `nome#tag`:
  - a tag vem de uma prova de trabalho presa à chave raiz (a mesma frase gera a mesma tag);
  - o nome fica no perfil público, como registro assinado na rede de supernós.
- **Supernó de sempre** (`Onyx-Backend/data/supernode.db`): registros da rede (`dht_records`: perfis, nomes, posts,
  backups, cartões, fotos), tabela de supernós (`net_peers`), mailbox, backups antigos, últimos cartões.
- **Cluster local** (`Onyx-Backend/cluster/snN/`): cada instância tem banco, chave, Tor e log próprios.
- **Celular:** identidade e tag (KeyVault), último perfil publicado, contatos e conversas (SQLCipher), cache de perfis
  e fotos (kv-store).

## Níveis

### Nível 1 — Zerar os registros da rede no supernó de sempre (perfis, nomes, posts, backups)
Mantém o `.onion`, a chave e a mailbox. Com o supernó **parado**:
```bash
cd /d/Codigos/MyCodes/Onyx/Onyx-Backend
node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/supernode.db');d.exec('DELETE FROM dht_records');d.close()"
```
- Os celulares **republicam o perfil** sozinhos ao ficar "pronto", e o backup de contatos 10 s depois de mudar algo.
  Então "sumir da busca" só dura até os apps abrirem de novo.
- Para sumir de vez, também é preciso limpar os celulares (nível 4).

### Nível 2 — Zerar o banco inteiro do supernó de sempre, mantendo `.onion` e chave
1. Parar o supernó (Ctrl+C no terminal do `npm start`).
2. Apagar **somente** o banco:
   ```bash
   cd /d/Codigos/MyCodes/Onyx/Onyx-Backend
   rm -f data/supernode.db data/supernode.db-wal data/supernode.db-shm
   ```
3. `npm start` (o banco é recriado vazio). Perde mailbox pendente, backups e registros da rede. Os apps republicam o
   perfil e o backup.

### Nível 3 — Resetar o supernó inteiro (novo `.onion` e nova chave)
1. Parar o supernó.
2. `rm -rf data/` em `Onyx-Backend` (mantém `tor-bin/`, não precisa rodar `setup:tor` de novo).
3. `npm start` → copiar o bloco impresso `{ onion, registryKey }` para `app/app.json → expo.extra.supernode`.
   `registryKey` é só a chave da identidade do supernó (o nome é histórico).
4. Reiniciar o Metro (`npm start` em `app/`). Mudar o `app.json` não exige APK novo, mas exige reiniciar o Metro e
   recarregar o app.

### Nível 3b — Cluster local
- Um supernó: `npm run cluster -- remove snN --confirmar` (ou o botão "Apagar supernó" no painel).
- Tudo: `npm run cluster -- reset --confirmar` (ou "Resetar cluster" no painel). Para todos e apaga `cluster/`.
- Se `app.json → expo.extra.supernode.seeds` apontava para o cluster, atualizar (`npm run cluster -- seeds`) ou
  remover a lista.

### Nível 4 — Celular
- **4a. Apagar identidade (mantém o app):** Perfil → Apagar identidade deste aparelho → criar ou restaurar pela
  frase.
  - Apaga: chaves, contatos, histórico e estado Signal (E2EE).
  - Restaurar a mesma frase traz de volta o mesmo `.onion`, a mesma tag e os contatos (backup na rede).
- **4b. Zerar tudo do app:** Configurações do Android → Apps → Onyx → Armazenamento → Limpar dados (ou desinstalar
  e instalar o APK de novo). Apaga também o cache de perfis e fotos.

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
