import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as netServer } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { formatLogRead } from '../src/admin.ts';
import { makeTransport } from '../src/net/transport.ts';
import { Observer } from '../src/observer/observer.ts';
import { COMMANDS, FIELDS, OPS, runQuery } from '../src/observer/query.ts';
import { startTor, type TorHandle } from '../src/tor.ts';
import * as C from './cluster-lib.ts';

/**
 * Observador da rede (Fase 5.0c) — painel SÓ LEITURA em http://localhost:7100.
 *
 *   npm run observador                 sementes do app (app/app.json + app/supernode.local.json), pelo Tor
 *   npm run observador -- --cluster    sementes do cluster local (cluster/), no modo dele (Tor ou direto)
 *   SEEDS=a,b npm run observador       sementes explícitas
 *
 * Variáveis: OBS_DIR (cache), OBS_EVERY_S (intervalo entre passos; padrão 60, cluster 10), OBS_PORT (7100), TOR_BIN.
 * Não é supernó: não publica .onion, não entra na rede e não guarda dados de ninguém.
 */
const cluster = process.argv.includes('--cluster');
const PORT = Number(process.env.OBS_PORT || 7100);

function seedsAndMode(): { seeds: string[]; direct: boolean } {
  if (process.env.SEEDS) return { seeds: process.env.SEEDS.split(',').map((s) => s.trim().replace(/\.onion$/, '')).filter(Boolean), direct: false };
  if (cluster) {
    const names = C.names();
    if (!names.length) throw new Error('nenhum cluster em cluster/ — suba com "npm run cluster -- up 6"');
    const seeds = names.map((n) => C.readAdmin(n)?.addr).filter((a): a is string => !!a);
    return { seeds, direct: C.readConf(names[0]).direct };
  }
  // Mesmo que o app enxerga: app.json + app/supernode.local.json por cima (ver app/app.config.ts).
  const appDir = resolve(C.ROOT, '..', 'app');
  const local = resolve(appDir, 'supernode.local.json');
  const sn = {
    ...(JSON.parse(readFileSync(resolve(appDir, 'app.json'), 'utf8')).expo?.extra?.supernode ?? {}),
    ...(existsSync(local) ? JSON.parse(readFileSync(local, 'utf8')) : {}),
  };
  const seeds = [...(Array.isArray(sn.seeds) ? sn.seeds : []), ...(sn.onion ? [sn.onion] : [])].map((s: string) => s.replace(/\.onion$/, ''));
  return { seeds: [...new Set(seeds)], direct: false };
}

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = netServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const { seeds, direct } = seedsAndMode();
if (!seeds.length) throw new Error('nenhuma semente (configure app.json → expo.extra.supernode.seeds, SEEDS, ou use --cluster)');
const dir = resolve(process.env.OBS_DIR || (cluster ? join(C.CLUSTER, 'observer') : join(C.ROOT, 'observer')));
mkdirSync(dir, { recursive: true });
const every = Number(process.env.OBS_EVERY_S || (cluster ? 10 : 60)) * 1000;
const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);

let tor: TorHandle | null = null;
let socksPort = 0;
if (!direct) {
  socksPort = await freePort();
  tor = await startTor({
    mode: 'spawn',
    torBin: resolve(process.env.TOR_BIN || join(C.ROOT, 'tor-bin', 'tor', 'tor.exe')),
    dataDir: dir,
    localPort: 0,
    hostnameFile: null,
    socksPort,
  });
}
const transport = makeTransport({ mode: direct ? 'direct' : 'tor', socksPort, timeoutMs: 60_000 });
const db = new DatabaseSync(join(dir, 'observer.db'));
db.exec('PRAGMA journal_mode = WAL;');
const obs = new Observer({ db, transport, seeds, allowDirect: direct, log });
// Aba Consultas → "sql": conexão separada, só leitura (não dá para alterar o cache por ela).
const ro = new DatabaseSync(join(dir, 'observer.db'), { readOnly: true });
const sql = (q: string) => ro.prepare(q).all() as Record<string, unknown>[];

console.log(`\nobservador: ${seeds.length} semente(s), ${direct ? 'sem Tor (cluster --direto)' : 'pelo Tor'}, um passo a cada ${every / 1000} s`);
console.log(`cache em ${dir}`);
console.log(`painel em http://localhost:${PORT}\n`);

let busy = false;
const tick = async () => {
  if (busy) return;
  busy = true;
  try {
    await obs.step();
  } catch (e) {
    log(`passo falhou: ${(e as Error).message}`);
  } finally {
    busy = false;
  }
};
if (tor) {
  log('esperando o Tor do observador…');
  await tor.ready;
}
void tick();
setInterval(tick, every);

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};
const body = (req: IncomingMessage) =>
  new Promise<any>((r) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      try {
        r(JSON.parse(b || '{}'));
      } catch {
        r({});
      }
    });
  });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(join(C.ROOT, 'scripts', 'observer.html')));
    }
    // Só lê o cache: abrir o painel não consulta a rede.
    if (url.pathname === '/api/state') return json(res, 200, { ...obs.state(), every, direct, seeds: seeds.length, busy });
    if (url.pathname === '/api/guide') return json(res, 200, { commands: COMMANDS, fields: FIELDS, ops: OPS });
    if (url.pathname === '/api/timeline') return json(res, 200, { hours: obs.timeline(String(url.searchParams.get('key')), Number(url.searchParams.get('days')) || 7) });
    if (url.pathname === '/api/export') {
      const at = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="onyx-rede-${at}.json"` });
      return res.end(JSON.stringify(obs.snapshot(), null, 2));
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'não encontrado' });
    // Ações sob demanda (consultas pequenas e limitadas):
    const b = await body(req);
    if (url.pathname === '/api/check') return json(res, 200, { ok: await obs.checkAlive(String(b.key)) });
    if (url.pathname === '/api/explorar') return json(res, 200, await obs.explore(String(b.key)));
    if (url.pathname === '/api/status') return json(res, 200, { status: await obs.fetchStatus(String(b.key)) });
    if (url.pathname === '/api/historico') return json(res, 200, { checks: obs.checks(String(b.key)) });
    if (url.pathname === '/api/consulta') return json(res, 200, await runQuery(String(b.q ?? ''), { obs, sql, formatLog: formatLogRead }));
    if (url.pathname === '/api/divulgacao') return json(res, 200, await obs.propagation(String(b.key)));
    if (url.pathname === '/api/passo') {
      await tick();
      return json(res, 200, { text: obs.lastStep?.text ?? '' });
    }
    if (url.pathname === '/api/autor') {
      const author = String(b.author ?? '').trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(author)) return json(res, 200, { text: 'informe a chave completa do autor (43 caracteres)' });
      const t0 = Date.now();
      return json(res, 200, { text: formatLogRead(author, await obs.author(author), Date.now() - t0) });
    }
    json(res, 404, { error: 'não encontrado' });
  } catch (e) {
    json(res, 200, { error: (e as Error).message, text: `erro: ${(e as Error).message}` });
  }
}).listen(PORT, '127.0.0.1');

const stop = () => {
  tor?.stop();
  transport.close();
  ro.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
if (!existsSync(join(C.ROOT, 'scripts', 'observer.html'))) log('aviso: observer.html não encontrado');
