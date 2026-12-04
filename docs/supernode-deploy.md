# Rodar um supernó fora do PC (Docker)

Um supernó é um Onion Service do Tor. Isso simplifica muito a hospedagem:
- **não precisa abrir porta, ter IP fixo nem domínio.** Ele só faz conexões de saída;
- qualquer máquina **sempre ligada** com Docker e internet serve: uma VPS, um PC velho em casa, um Raspberry Pi;
- 1 núcleo e 1 GB de RAM bastam para começar.

Código: [`supernode/`](../supernode/). Healthcheck: `http://<onion>.onion/health` (abre no Tor Browser).

## 1. Criar o supernó (no seu PC, com o repositório)
```bash
cd supernode
npm install
npm run create-supernode -- vps1
```
Isso cria `onyx-supernodes/vps1/` na raiz do repositório. A pasta é **ignorada pelo git** e tem:

| O quê | Para quê |
|---|---|
| `chaves/` | **Secreta.** Chave do supernó e do `.onion`. Faça uma cópia em lugar seguro. |
| `src/`, `Dockerfile`, `package*.json`, … | O código do supernó: a pasta sobe sozinha, sem o repositório. |
| `.env` | Nome exibido e sementes (por onde ele entra na rede). |
| `docker-compose.yml` | Como subir. |
| `LEIA-ME.md` | Endereço, chave e os comandos deste supernó. |

O `.onion` e a chave aparecem na hora, antes de subir.

O supernó novo entra na lista `seeds` do `app.json`: é por onde o app entra na rede. Todos os supernós são iguais.
Não existe supernó "principal" ([ADR 0023](decisions/0023-mailbox-na-rede.md)): perfis, posts, backup e a mailbox
de cada pessoa ficam nos 3 supernós mais próximos dela na rede. Quanto mais supernós sempre ligados, melhor.

**Opções:**
- **`--seeds a,b`:** escolhe por quais supernós ele entra. O padrão são os do `app.json`.
- **`--rede-nova`:** começa uma rede sozinho.
- **`--nome-exibido "Onyx São Paulo"`:** muda o nome mostrado.
- **`--sem-app`:** não mexe no `app.json`.
- **`--saida <pasta>`:** cria em outro lugar.

Se o `app.json` mudou, abra uma PR com ele. Depois do merge, a próxima release (`vX.Y.Z`) gera um APK que já conhece o supernó novo.

## 2. Onde hospedar (de graça)
As condições dos planos gratuitos mudam: confira no site de cada um antes de criar a conta.

| Opção | Máquina | Observações |
|---|---|---|
| **Oracle Cloud Always Free** | ARM Ampere (até 4 núcleos e 24 GB, divididos entre VMs) ou VM AMD pequena (1 GB) | Pede cartão só para verificar. Instâncias gratuitas **muito ociosas por 7 dias podem ser recuperadas** pela Oracle. Converter a conta para *Pay As You Go* evita isso e continua sem custo dentro dos limites gratuitos. A ARM às vezes dá "sem capacidade": tente outra zona ou a VM AMD. Em São Paulo (dez/2026), numa conta nova, **as duas** deram "Out of capacity"; contas *Pay As You Go* costumam conseguir mais fácil. |
| **Google Cloud (e2-micro)** | 2 vCPU compartilhadas, 1 GB, 30 GB de disco, só em algumas regiões dos EUA | Grátis sem prazo, mas o tráfego de saída gratuito é pequeno: pode cobrar centavos. |
| **Em casa** (recomendado) | PC velho, Raspberry Pi 4/5 | Grátis de verdade. Não precisa mexer no roteador nem abrir porta. Só precisa ficar ligado. O supernó de teste roda numa Raspberry Pi 5 (Debian 13, 64 bits): Docker pelo `get.docker.com`, depois `docker compose up -d --build`. |

Não servem: serviços que "dormem" sem acesso ou não têm disco persistente (o supernó guarda chaves e banco), nem planos
grátis só por alguns meses.

### Oracle Cloud, passo a passo
1. Crie a conta em cloud.oracle.com e escolha uma região perto de você. A região não muda depois.
2. **Compute → Instances → Create instance.**
   - **Imagem:** Ubuntu 24.04.
   - **Shape:** `VM.Standard.A1.Flex` (ARM, 1 OCPU e 6 GB bastam) ou `VM.Standard.E2.1.Micro`.
   - **SSH:** baixe a chave privada gerada ou envie a sua.
   - Não precisa liberar porta nenhuma no firewall. Deixe só o SSH (22).
3. Entre na máquina: `ssh -i chave.key ubuntu@<ip-público>`.
4. Siga a seção 3.

## 3. Subir na máquina (Linux)
```bash
# Docker (uma vez)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker

# do seu PC, copie a pasta do supernó (PowerShell ou Git Bash):
#   scp -r -i chave.key onyx-supernodes/vps1 ubuntu@<ip-público>:~/

cd ~/vps1
docker compose up -d --build
docker compose logs -f      # espere "supernó pronto" (1 a 5 min na primeira vez); Ctrl+C só sai dos logs
```

**Conferir:**
- `docker compose ps`: depois de alguns minutos, o STATUS fica `healthy`.
- `curl -s localhost` não funciona, porque o servidor só escuta dentro do container. Use o Tor Browser em
  `http://<onion>.onion/health` ou `docker compose exec supernode npm run admin -- status`.

O container reinicia sozinho se cair ou se a máquina reiniciar (`restart: unless-stopped`).

## 4. Dia a dia
```bash
docker compose exec supernode npm run admin -- status     # resumo
docker compose exec supernode npm run admin -- peers      # outros supernós que ele conhece
docker compose exec supernode npm run admin -- ajuda      # todos os comandos
docker compose logs --tail 100
```

**Atualizar o código:**
1. No PC, copie para a pasta do supernó as pastas `src/`, `docker/` e `scripts/` e os arquivos `Dockerfile`,
   `package.json` e `package-lock.json` do repositório. **Não** copie a `chaves/`.
2. Mande a pasta para o servidor de novo.
3. Rode `docker compose up -d --build`.

O banco e as chaves ficam no volume `dados` e não se perdem.

**Backup:** o comando está no `LEIA-ME.md` de cada supernó. O que é insubstituível é a pasta `chaves/`; o resto se
recupera da rede (registros replicados nos K supernós).

## 5. Sem o create-supernode
A imagem também roda sozinha. Ela gera as chaves no primeiro start, e o `.onion` aparece nos logs:
```bash
cd supernode
docker build -t onyx-supernode .
docker run -d --name onyx -v onyx-dados:/data -e SEEDS=<onion1,onion2> --restart unless-stopped onyx-supernode
docker logs -f onyx
```

## Como funciona por dentro
- **Imagem:** Node 22 e o Tor do Debian, para amd64 e arm64. O supernó inicia o próprio Tor (`TOR_MODE=spawn`).
- **Volume `/data`:** `identity.json`, banco SQLite e estado do Tor. No primeiro start, o `entrypoint.sh` copia
  `chaves/` (montada em `/seed`) para o volume, ajusta as permissões que o Tor exige e roda como o usuário `node`.
- **Chave do `.onion`:** gerada pelo `create-supernode` no mesmo formato do Tor (`hs_ed25519_secret_key`), em
  `supernode/src/onionKey.ts`, com teste contra o vetor do próprio Tor.
- **`/health`:** JSON com nome, versão, `.onion`, tempo no ar, estado do Tor e quantos supernós ativos ele conhece.
  Nada sobre usuários. O Docker usa essa rota no `HEALTHCHECK`.
