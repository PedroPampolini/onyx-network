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
  // ---- Rede de supernós (Fase 5, ADR 0020)
  /** Endereços de supernós para entrar na rede (.onion sem sufixo, separados por vírgula). Vazio = rede nova. */
  seeds: env('SEEDS', '')
    .split(',')
    .map((s) => s.trim().replace(/\.onion$/, ''))
    .filter(Boolean),
  /** tor (padrão) ou direct (sem Tor, só 127.0.0.1 — testes e cluster --direto). */
  netTransport: env('NET_TRANSPORT', 'tor') as 'tor' | 'direct',
  /** Porta SOCKS do Tor do supernó (conexões de saída para outros supernós). 0 = livre automática. */
  socksPort: Number(env('SOCKS_PORT', '0')),
  /** prod (padrão) ou test (prazos em minutos, para o cluster local). */
  netProfile: env('NET_PROFILE', 'prod') as 'prod' | 'test',
  /** Porta do admin (só 127.0.0.1). 0 = livre automática; -1 = desligado. Porta e token vão em DATA_DIR/admin.json. */
  adminPort: Number(env('ADMIN_PORT', '0')),
  /** Sobrescreve o limite de entradas por janela (testes). */
  joinsPerWindow: process.env.NET_JOINS_PER_WINDOW ? Number(process.env.NET_JOINS_PER_WINDOW) : null,
};

if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) throw new Error('PORT inválida');
if (config.port === 0 && config.torMode === 'external') throw new Error('TOR_MODE=external exige PORT fixa (a mesma do HiddenServicePort)');
if (config.netTransport !== 'tor' && config.netTransport !== 'direct') throw new Error('NET_TRANSPORT deve ser tor ou direct');
if (config.netProfile !== 'prod' && config.netProfile !== 'test') throw new Error('NET_PROFILE deve ser prod ou test');
if (config.torMode !== 'spawn' && config.torMode !== 'external') throw new Error('TOR_MODE deve ser spawn ou external');
