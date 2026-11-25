import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Carrega .env simples (KEY=valor) sem dependência extra. Variáveis do ambiente têm prioridade. */
function loadDotEnv() {
  const file = resolve('.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

const env = (k: string, d: string) => process.env[k]?.trim() || d;

export const config = {
  /** 0 = porta livre automática (o torrc é regenerado a cada início). Fixe no Docker. */
  port: Number(env('PORT', '0')),
  dataDir: resolve(env('DATA_DIR', './data')),
  nodeName: env('NODE_NAME', 'Onyx Supernó'),
  torMode: env('TOR_MODE', 'spawn') as 'spawn' | 'external',
  torBin: resolve(env('TOR_BIN', './tor-bin/tor/tor.exe')),
  torHostnameFile: process.env.TOR_HOSTNAME_FILE ? resolve(process.env.TOR_HOSTNAME_FILE) : null,
};

if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) throw new Error('PORT inválida');
if (config.port === 0 && config.torMode === 'external') throw new Error('TOR_MODE=external exige PORT fixa (a mesma do HiddenServicePort)');
if (config.torMode !== 'spawn' && config.torMode !== 'external') throw new Error('TOR_MODE deve ser spawn ou external');
