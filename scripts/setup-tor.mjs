// Baixa o Tor Expert Bundle (Windows x64) oficial para ./tor-bin e confere o SHA-256
// publicado pelo Tor Project. Uso: npm run setup:tor
//
// Limitação: confere o hash contra sha256sums-signed-build.txt, mas não verifica a
// assinatura GPG desse arquivo. Para produção, use o Tor do sistema/Docker oficial.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = 'https://dist.torproject.org/torbrowser/';
const OUT = resolve('tor-bin');

if (process.platform !== 'win32') {
  console.error('Este script baixa o bundle de Windows. Em Linux/macOS instale o pacote "tor" do sistema e defina TOR_BIN.');
  process.exit(1);
}

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

const listing = await text(BASE);
const versions = [...listing.matchAll(/href="(\d+\.\d+(?:\.\d+)?)\/"/g)].map((m) => m[1]);
if (versions.length === 0) throw new Error('nenhuma versão estável encontrada');
versions.sort((a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
});
const version = versions.at(-1);
const file = `tor-expert-bundle-windows-x86_64-${version}.tar.gz`;
console.log(`Tor Expert Bundle ${version}`);

const sums = await text(`${BASE}${version}/sha256sums-signed-build.txt`);
const expected = sums.split('\n').find((l) => l.trim().endsWith(file))?.split(/\s+/)[0];
if (!expected) throw new Error(`hash de ${file} não encontrado`);

const res = await fetch(`${BASE}${version}/${file}`);
if (!res.ok) throw new Error(`download falhou: HTTP ${res.status}`);
const data = Buffer.from(await res.arrayBuffer());
const actual = createHash('sha256').update(data).digest('hex');
if (actual !== expected) throw new Error(`SHA-256 não confere!\n esperado ${expected}\n obtido   ${actual}`);
console.log('SHA-256 conferido.');

if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const archive = join(OUT, file);
writeFileSync(archive, data);
// tar.exe vem com o Windows 10+. Caminho relativo + cwd: o GNU tar (ex.: do Git Bash)
// trataria "D:\..." como host remoto.
execFileSync('tar', ['-xzf', file], { cwd: OUT, stdio: 'inherit' });
rmSync(archive);

const bin = join(OUT, 'tor', 'tor.exe');
if (!existsSync(bin)) throw new Error(`tor.exe não encontrado em ${bin}`);
console.log(`Pronto: ${bin}`);
