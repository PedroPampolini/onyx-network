import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { loadOrCreateKeys } from '../src/identity.ts';
import { writeOnionKey } from '../src/onionKey.ts';
import { randomBytes } from '../src/protocol/crypto.ts';

/**
 * Cria um supernó novo, pronto para subir com Docker em qualquer máquina (VPS, PC em casa, Raspberry Pi):
 *
 *   npm run create-supernode -- <nome> [opções]
 *
 *   --seeds a,b         supernós para entrar na rede (padrão: os do app.json; vazio = rede nova)
 *   --rede-nova          não entra em rede nenhuma (é o primeiro supernó de uma rede)
 *   --nome-exibido "X"   nome mostrado no cartão e no painel (padrão: "Onyx <nome>")
 *   --sem-app            não mexe no app/app.json
 *   --saida <pasta>      onde criar (padrão: onyx-supernodes/ na raiz do repositório, ignorada pelo git)
 *
 * Gera a chave do supernó e a do .onion AQUI (sem rodar o Tor), então o endereço já sai pronto, e copia o código do
 * supernó para a pasta, que fica completa: basta levá-la para o servidor e rodar `docker compose up -d --build`.
 *
 * Todos os supernós são iguais (ADR 0023): não existe supernó "principal". O novo entra na lista de sementes do app
 * (app.json → expo.extra.supernode.seeds), que é só por onde o app entra na rede.
 */
const SUPERNODE = resolve(import.meta.dirname, '..');
const REPO = resolve(SUPERNODE, '..');
const APP_JSON = join(REPO, 'app', 'app.json');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    // Opção antiga (havia um supernó principal até o ADR 0023): aceita e ignora, com aviso.
    principal: { type: 'boolean', default: false },
    seeds: { type: 'string' },
    'rede-nova': { type: 'boolean', default: false },
    'nome-exibido': { type: 'string' },
    'sem-app': { type: 'boolean', default: false },
    saida: { type: 'string' },
  },
});

const fail = (msg: string): never => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};

if (values.principal) console.warn('\n! --principal não existe mais: todos os supernós são iguais (ADR 0023). Seguindo sem ela.');
const name = positionals[0] ?? fail('Falta o nome. Ex.: npm run create-supernode -- vps1');
if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(name)) fail('Nome: 2 a 31 caracteres, a-z, 0-9 e hífen (ex.: vps1, oracle-sp).');
const display = (values['nome-exibido'] ?? `Onyx ${name}`).replace(/[\r\n"]/g, ' ').trim().slice(0, 40);
const outRoot = resolve(values.saida ?? join(REPO, 'onyx-supernodes'));
const dir = join(outRoot, name);
if (existsSync(dir)) fail(`${dir} já existe. Escolha outro nome (ou apague a pasta, se tiver certeza: ela tem as chaves).`);

// ---------------------------------------------------------------- sementes
type SupernodeCfg = { onion?: string; registryKey?: string; seeds?: string[] };
type AppJson = { expo: { extra?: { supernode?: SupernodeCfg } } };
const ONION = /^[a-z2-7]{56}$/;
const clean = (s: string) => s.trim().replace(/\.onion$/, '');
const appJson = existsSync(APP_JSON) ? (JSON.parse(readFileSync(APP_JSON, 'utf8')) as AppJson) : null;
const appCfg: SupernodeCfg = appJson?.expo.extra?.supernode ?? {};

let seeds: string[];
if (values['rede-nova']) seeds = [];
else if (values.seeds !== undefined) seeds = values.seeds.split(',').map(clean).filter(Boolean);
else seeds = [...(appCfg.seeds ?? []), ...(appCfg.onion ? [appCfg.onion] : [])].map(clean);
seeds = seeds.filter((s, i, a) => a.indexOf(s) === i);
const bad = seeds.find((s) => !ONION.test(s));
if (bad) fail(`Semente inválida: "${bad}" (precisa ser um .onion v3, 56 caracteres).`);

// ---------------------------------------------------------------- pasta e chaves
mkdirSync(dir, { recursive: true });
const keysDir = join(dir, 'chaves');
const keys = loadOrCreateKeys(keysDir);
const onion = writeOnionKey(join(keysDir, 'tor', 'hs'), randomBytes(32));

// Código do supernó (só o necessário para a imagem: nada de dados, cluster, testes ou binários do Windows).
for (const f of ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'tsconfig.json', 'LICENSE']) {
  if (existsSync(join(SUPERNODE, f))) cpSync(join(SUPERNODE, f), join(dir, f));
}
cpSync(join(SUPERNODE, 'src'), join(dir, 'src'), { recursive: true });
cpSync(join(SUPERNODE, 'docker'), join(dir, 'docker'), { recursive: true });
mkdirSync(join(dir, 'scripts'), { recursive: true });
cpSync(join(SUPERNODE, 'scripts', 'admin.ts'), join(dir, 'scripts', 'admin.ts'));

const lf = (s: string) => s.replace(/\r\n/g, '\n');
writeFileSync(
  join(dir, '.env'),
  lf(`# Supernó Onyx "${name}" — criado em ${new Date().toISOString().slice(0, 10)} por npm run create-supernode.
# Porta, Tor e pasta de dados já vêm do Dockerfile; aqui fica só o que é deste supernó.

# Nome mostrado no cartão, no painel e no /health
NODE_NAME=${display}

# Supernós para entrar na rede (.onion separados por vírgula). Vazio = este é o primeiro de uma rede nova.
SEEDS=${seeds.join(',')}

# prod = prazos normais de produção (quarentena, replicação)
NET_PROFILE=prod
`),
);

writeFileSync(
  join(dir, 'docker-compose.yml'),
  lf(`# Supernó Onyx "${name}". Subir: docker compose up -d --build
services:
  supernode:
    build: .
    image: onyx-supernode:local
    container_name: onyx-${name}
    restart: unless-stopped
    env_file: .env
    volumes:
      # banco, chaves e estado do Tor (persistem entre atualizações)
      - dados:/data
      # chaves geradas pelo create-supernode: copiadas para "dados" só na primeira vez
      - ./chaves:/seed:ro
    logging:
      driver: local
      options:
        max-size: 10m
        max-file: "3"

volumes:
  dados:
`),
);

const info = { name, display, onion, key: keys.root, seeds, createdAt: new Date().toISOString() };
writeFileSync(join(dir, 'supernode.json'), JSON.stringify(info, null, 2) + '\n');

writeFileSync(
  join(dir, 'LEIA-ME.md'),
  lf(`# Supernó Onyx "${name}"

- **Endereço:** \`${onion}.onion\`
- **Chave do supernó:**\`${keys.root}\`
- **Sementes:** ${seeds.length ? seeds.map((s) => `\`${s.slice(0, 8)}…\``).join(', ') : 'nenhuma (rede nova)'}

## ⚠️ A pasta \`chaves/\` é secreta
Ela é a identidade deste supernó (a chave dele e a do \`.onion\`). Quem tiver a pasta pode se passar por ele.
- Não coloque em git, não mande por chat, não deixe em pasta pública.
- **Guarde uma cópia em lugar seguro.** Se perder, o supernó vira outro (outro \`.onion\`), e o app precisa ser
  atualizado.

## Subir
Precisa só do Docker (com o plugin compose). **Não precisa abrir porta nenhuma**: é um Onion Service do Tor.

\`\`\`bash
# copie esta pasta inteira para o servidor (ex.: scp -r ${name} usuario@servidor:~/), depois, nela:
docker compose up -d --build
docker compose logs -f          # acompanhe até "supernó pronto" (1 a 5 min na primeira vez)
\`\`\`

## Conferir se está no ar
- No servidor: \`docker compose ps\` (coluna STATUS mostra \`healthy\` depois de alguns minutos).
- De qualquer lugar, pelo Tor Browser: http://${onion}.onion/health

## Administrar
\`\`\`bash
docker compose exec supernode npm run admin -- status
docker compose exec supernode npm run admin -- peers
docker compose exec supernode npm run admin -- ajuda
\`\`\`

## Atualizar o código
Gere a pasta de novo só se quiser OUTRO supernó. Para atualizar este, copie por cima as pastas \`src/\`, \`docker/\`,
\`scripts/\` e os arquivos \`Dockerfile\`, \`package.json\` e \`package-lock.json\` do repositório (NÃO a pasta
\`chaves/\`) e rode \`docker compose up -d --build\`. Os dados ficam no volume.

## Backup dos dados
\`\`\`bash
docker compose stop
docker run --rm -v ${name}_dados:/data -v "$PWD":/out alpine tar czf /out/dados-$(date +%F).tar.gz -C /data .
docker compose start
\`\`\`
(o nome do volume aparece em \`docker volume ls\`; normalmente é \`<pasta>_dados\`)
`),
);

// ---------------------------------------------------------------- app.json
const changes: string[] = [];
if (!values['sem-app'] && appJson) {
  const extra = (appJson.expo.extra ??= {});
  const cfg = (extra.supernode ??= {});
  const list = (cfg.seeds ?? []).map(clean);
  // Formato antigo (supernó principal): o onion dele vira mais uma semente.
  if (cfg.onion) {
    const old = clean(cfg.onion);
    if (!list.includes(old)) list.push(old);
    delete cfg.onion;
    delete cfg.registryKey;
    changes.push('onion/registryKey antigos → seeds');
  }
  if (!list.includes(onion)) list.push(onion);
  cfg.seeds = list;
  changes.push(`seeds: + ${onion}`);
  writeFileSync(APP_JSON, JSON.stringify(appJson, null, 2) + '\n');
}

console.log(`
================ SUPERNÓ CRIADO ================
nome       : ${name} ("${display}")
pasta      : ${dir}
endereço   : ${onion}.onion
chave      : ${keys.root}
sementes   : ${seeds.length ? seeds.map((s) => s.slice(0, 8) + '…').join(', ') : '(nenhuma: rede nova)'}
app.json   : ${changes.length ? changes.join(' | ') : 'sem mudanças'}
================================================

Próximos passos:
  1. Guarde uma cópia da pasta chaves/ em lugar seguro (é a identidade do supernó).
  2. Leve a pasta para o servidor e rode: docker compose up -d --build
  3. Confira: http://${onion}.onion/health (Tor Browser)
${changes.length ? `  4. O app/app.json mudou: abra uma PR (${relative(REPO, APP_JSON)}) e, depois do merge, lance uma release.` : ''}
Passo a passo completo: ${join(dir, 'LEIA-ME.md')}
`);
