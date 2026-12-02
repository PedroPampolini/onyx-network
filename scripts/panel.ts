import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import * as C from './cluster-lib.ts';

/**
 * Painel do cluster local: http://localhost:7000 (só 127.0.0.1).
 * Lê cluster/ e fala com o admin de cada supernó (token de cada admin.json).
 */
const PORT = Number(process.env.PANEL_PORT || 7000);
const HTML = join(C.ROOT, 'scripts', 'panel.html');

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};
const readBody = (req: IncomingMessage) =>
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

/** Mensagens das ações em andamento (subir, adicionar…), mostradas no painel. */
const actionLog: string[] = [];
const note = (s: string) => {
  actionLog.push(`${new Date().toISOString().slice(11, 19)}  ${s}`);
  if (actionLog.length > 200) actionLog.shift();
};

async function nodes() {
  return Promise.all(
    C.names().map(async (name) => {
      const running = C.isRunning(name);
      const conf = C.readConf(name);
      const status = running ? await C.adminCall(name, '/status').catch(() => null) : null;
      const peers = running ? await C.adminCall(name, '/peers').catch(() => null) : null;
      return { name, running, direct: conf.direct, addr: C.readAdmin(name)?.addr ?? null, status, peers: peers?.peers ?? [] };
    }),
  );
}

async function action(b: any): Promise<string> {
  switch (b.action) {
    case 'up':
      void C.up(Number(b.n) || 6, !!b.direct, note).catch((e) => note(`erro: ${e.message}`));
      return 'subindo… (acompanhe as mensagens)';
    case 'add':
      if (b.fake) return C.cmd(b.via || 'sn1', 'teste-join-falso 1');
      if (b.flood) return C.cmd(b.via || 'sn1', `teste-join-falso ${Number(b.flood) || 20}`);
      void C.add(b.via || 'sn1', note).catch((e) => note(`erro: ${e.message}`));
      return 'adicionando…';
    case 'stop':
      return C.stop(b.name) ? `${b.name} derrubado` : `${b.name} não estava rodando`;
    case 'start':
      C.start(b.name);
      void C.waitAdmin(b.name).then((a) => note(`${b.name} em ${a.addr}`), (e) => note(`erro: ${e.message}`));
      return `${b.name} iniciando…`;
    case 'down':
      return `derrubados: ${C.down().join(', ') || '(nenhum)'}`;
    case 'remove':
      note(`${b.name}: parando e apagando (pode levar alguns segundos enquanto o Tor solta os arquivos)…`);
      void C.remove(String(b.name)).then(() => note(`${b.name} apagado`), (e) => note(`erro: ${e.message}`));
      return `apagando ${b.name}…`;
    case 'reset':
      note('resetando o cluster: parando todos e apagando cluster/…');
      void C.resetAll().then(() => note('cluster apagado'), (e) => note(`erro: ${e.message}`));
      return 'resetando…';
    default:
      return 'ação desconhecida';
  }
}

/** Log ao vivo (Server-Sent Events): últimos ~16 KB e depois o que for chegando. */
function streamLog(name: string, req: IncomingMessage, res: ServerResponse) {
  const f = C.logFile(name);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  let pos = existsSync(f) ? Math.max(0, statSync(f).size - 16_000) : 0;
  const tick = () => {
    if (!existsSync(f)) return;
    const size = statSync(f).size;
    if (size < pos) pos = 0;
    if (size === pos) return;
    const fd = openSync(f, 'r');
    const buf = Buffer.alloc(size - pos);
    readSync(fd, buf, 0, buf.length, pos);
    closeSync(fd);
    pos = size;
    res.write(`data: ${JSON.stringify(buf.toString('utf8'))}\n\n`);
  };
  tick();
  const t = setInterval(tick, 500);
  req.on('close', () => clearInterval(t));
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(readFileSync(HTML));
    }
    if (url.pathname === '/api/nodes') return json(res, 200, { nodes: await nodes(), actions: actionLog.slice(-30) });
    let m = url.pathname.match(/^\/api\/logs\/(sn\d+)$/);
    if (m) return streamLog(m[1], req, res);
    m = url.pathname.match(/^\/api\/cmd\/(sn\d+)$/);
    if (m && req.method === 'POST') {
      const b = await readBody(req);
      return json(res, 200, { text: await C.cmd(m[1], String(b.line ?? '')) });
    }
    // Bancos (lidos direto do arquivo, só leitura: funciona com o supernó parado).
    if (url.pathname === '/api/dbgeral') return json(res, 200, C.dbOverview(url.searchParams.get('filter') ?? ''));
    m = url.pathname.match(/^\/api\/db\/(sn\d+)$/);
    if (m) {
      const table = url.searchParams.get('table');
      if (!table) return json(res, 200, { tables: C.dbTables(m[1]) });
      return json(res, 200, C.dbRows(m[1], table, Number(url.searchParams.get('offset')) || 0, url.searchParams.get('filter') ?? ''));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') return json(res, 200, { text: await action(await readBody(req)) });
    json(res, 404, { error: 'não encontrado' });
  } catch (e) {
    json(res, 200, { text: `erro: ${(e as Error).message}`, error: (e as Error).message });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`painel do cluster em http://localhost:${PORT}`));
