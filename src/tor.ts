import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { log } from './log.ts';

/**
 * Publica o supernó como Onion Service.
 *
 * - spawn (desenvolvimento): inicia o tor.exe com um torrc próprio em DATA_DIR/tor.
 *   HiddenServiceDir persistente => o .onion é o mesmo a cada execução.
 * - external (Docker/produção): o Tor roda em outro processo/container com o mesmo
 *   torrc; aqui só lemos o arquivo hostname.
 */
export type TorHandle = { onion: string; ready: Promise<void>; stop: () => void };

const ONION_RE = /^([a-z2-7]{56})\.onion$/;

export async function startTor(opts: {
  mode: 'spawn' | 'external';
  torBin: string;
  dataDir: string;
  localPort: number;
  hostnameFile: string | null;
  /** Porta SOCKS para conexões de saída (outros supernós). 0 = sem SOCKS. */
  socksPort: number;
}): Promise<TorHandle> {
  if (opts.mode === 'external') {
    if (!opts.hostnameFile) throw new Error('TOR_MODE=external exige TOR_HOSTNAME_FILE');
    const onion = await waitForHostname(opts.hostnameFile, 60_000);
    return { onion, ready: Promise.resolve(), stop: () => {} };
  }

  if (!existsSync(opts.torBin)) {
    throw new Error(`tor não encontrado em ${opts.torBin}. Rode "npm run setup:tor" ou defina TOR_BIN.`);
  }
  const torDir = join(opts.dataDir, 'tor');
  const hsDir = join(torDir, 'hs');
  mkdirSync(hsDir, { recursive: true });
  // torrc: strings entre aspas aceitam escapes estilo C — no Windows, dobrar as barras invertidas.
  const q = (p: string) => `"${p.replace(/\\/g, '\\\\')}"`;
  // GeoIP do próprio bundle (evita avisos; não é usado pelo Onion Service).
  const geoip = join(dirname(opts.torBin), '..', 'data');
  const torrc = [
    '# Gerado pelo supernó Onyx — não editar (é sobrescrito a cada início).',
    `DataDirectory ${q(join(torDir, 'data'))}`,
    // SOCKS só em 127.0.0.1, numa porta própria: o supernó conecta nos outros supernós por aqui.
    opts.socksPort ? `SocksPort 127.0.0.1:${opts.socksPort}` : 'SocksPort 0',
    // localPort 0 = só cliente (observador): sem Onion Service.
    ...(opts.localPort ? [`HiddenServiceDir ${q(hsDir)}`, `HiddenServicePort 80 127.0.0.1:${opts.localPort}`] : []),
    ...(existsSync(join(geoip, 'geoip')) ? [`GeoIPFile ${q(join(geoip, 'geoip'))}`, `GeoIPv6File ${q(join(geoip, 'geoip6'))}`] : []),
    // Tor encerra sozinho se o processo do supernó morrer (evita tor.exe órfão).
    `__OwningControllerProcess ${process.pid}`,
    'Log notice stdout',
  ].join('\n');
  const torrcPath = join(torDir, 'torrc');
  writeFileSync(torrcPath, torrc + '\n');

  // Windows: grupo de processos próprio (sem console), para um Ctrl+C em OUTRO terminal não derrubar o Tor
  // (aconteceu com o cluster: os supernós ficaram vivos sem Tor). Ele continua morrendo junto com o supernó por
  // causa do __OwningControllerProcess.
  const child: ChildProcess = spawn(opts.torBin, ['-f', torrcPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform === 'win32',
    windowsHide: true,
  });
  let resolveReady!: () => void;
  let rejectReady!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  const onLine = (line: string) => {
    const boot = line.match(/Bootstrapped (\d+)%[^:]*: (.*)$/);
    if (boot) {
      log.info(`tor ${boot[1]}% — ${boot[2]}`);
      if (boot[1] === '100') resolveReady();
    } else if (/\[(warn|err)\]/.test(line)) {
      log.warn(`tor: ${line.replace(/^.*\[(warn|err)\]\s*/, '')}`);
    }
  };
  let buf = '';
  child.stdout?.on('data', (d: Buffer) => {
    buf += d.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    lines.forEach(onLine);
  });
  child.stderr?.on('data', (d: Buffer) => log.warn(`tor stderr: ${d.toString().trim()}`));
  let stopping = false;
  child.on('exit', (code) => {
    rejectReady(new Error(`tor encerrou (código ${code})`));
    if (stopping) return;
    if (code !== 0 && code !== null) log.error(`tor encerrou com código ${code}`);
    // Sem Tor o supernó não alcança nem é alcançado: melhor encerrar (aparece "parado") do que ficar vivo e inútil.
    log.error('sem Tor, o supernó não funciona — encerrando. Suba de novo (npm start, ou npm run cluster -- start snN).');
    setTimeout(() => process.exit(1), 200);
  });

  const onion = opts.localPort ? await waitForHostname(join(hsDir, 'hostname'), 60_000) : '';
  return {
    onion,
    ready,
    stop: () => {
      stopping = true;
      child.kill();
    },
  };
}

async function waitForHostname(file: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const m = readFileSync(file, 'utf8').trim().match(ONION_RE);
      if (m) return m[1];
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`hostname do Onion Service não apareceu em ${file}`);
}
