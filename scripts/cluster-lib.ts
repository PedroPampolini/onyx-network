import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { nodeId } from '../src/net/nodeRecord.ts';
import { cmpDist } from '../src/net/xor.ts';
import { b64, publicKey, unb64 } from '../src/protocol/crypto.ts';

/**
 * Cluster local de supernós (teste da Fase 5). Cada instância é totalmente isolada:
 *   cluster/snN/data/   banco, identity.json, Tor (DataDirectory + HiddenServiceDir), admin.json
 *   cluster/snN/log.txt saída do processo
 *   cluster/snN/conf.json sementes e modo
 * Processo Node, tor.exe, porta HTTP, porta SOCKS e porta de admin próprios (todas automáticas).
 */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Pasta do cluster (CLUSTER_DIR troca, para ter mais de um cluster de teste). */
export const CLUSTER = process.env.CLUSTER_DIR ? resolve(process.env.CLUSTER_DIR) : join(ROOT, 'cluster');

export type Conf = { name: string; seeds: string[]; direct: boolean; joinsPerWindow?: number };
export type AdminInfo = { port: number; token: string; name: string; addr: string; pid: number; beat?: number };

const dirOf = (name: string) => join(CLUSTER, name);
export const logFile = (name: string) => join(dirOf(name), 'log.txt');

export function names(): string[] {
  if (!existsSync(CLUSTER)) return [];
  return readdirSync(CLUSTER)
    .filter((d) => /^sn\d+$/.test(d) && existsSync(join(CLUSTER, d, 'conf.json')))
    .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
}

export const nextName = () => `sn${Math.max(0, ...names().map((n) => Number(n.slice(2)))) + 1}`;

export function readConf(name: string): Conf {
  return JSON.parse(readFileSync(join(dirOf(name), 'conf.json'), 'utf8'));
}

export function readAdmin(name: string): AdminInfo | null {
  const f = join(dirOf(name), 'data', 'admin.json');
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function pidOf(name: string): number | null {
  const f = join(dirOf(name), 'pid');
  return existsSync(f) ? Number(readFileSync(f, 'utf8')) || null : null;
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * O PID sozinho não basta: o Windows reaproveita PIDs, e "derrubar" poderia matar outro programa.
 * Só é o nosso supernó se o admin.json tiver o mesmo PID com batimento recente (renovado a cada 5 s),
 * ou se ele acabou de ser iniciado (até 90 s, antes de o admin existir).
 */
export function isRunning(name: string): boolean {
  const pid = pidOf(name);
  if (!pid || !pidAlive(pid)) return false;
  const a = readAdmin(name);
  if (a?.pid === pid) return Date.now() - (a.beat ?? 0) < 20_000;
  const f = join(dirOf(name), 'pid');
  return Date.now() - statSync(f).mtimeMs < 90_000;
}

export function create(conf: Conf) {
  mkdirSync(join(dirOf(conf.name), 'data'), { recursive: true });
  writeFileSync(join(dirOf(conf.name), 'conf.json'), JSON.stringify(conf, null, 2));
}

export function start(name: string) {
  if (isRunning(name)) return;
  const conf = readConf(name);
  const data = join(dirOf(name), 'data');
  rmSync(join(data, 'admin.json'), { force: true });
  const fd = openSync(logFile(name), 'a');
  writeSync(fd, `\n======== ${new Date().toISOString()} início de ${name} ========\n`);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/main.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: data,
      NODE_NAME: name,
      SEEDS: conf.seeds.join(','),
      NET_PROFILE: 'test',
      NET_TRANSPORT: conf.direct ? 'direct' : 'tor',
      PORT: '0',
      SOCKS_PORT: '0',
      ADMIN_PORT: '0',
      ...(conf.joinsPerWindow ? { NET_JOINS_PER_WINDOW: String(conf.joinsPerWindow) } : {}),
    },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  writeFileSync(join(dirOf(name), 'pid'), String(child.pid));
  child.unref();
}

export function stop(name: string): boolean {
  const pid = pidOf(name);
  if (!pid || !isRunning(name)) return false;
  try {
    process.kill(pid);
  } catch {
    /* já saiu */
  }
  // O tor.exe do supernó encerra sozinho (__OwningControllerProcess).
  return true;
}

/** Espera o supernó publicar o endereço (admin.json). No modo Tor leva alguns segundos. */
export async function waitAdmin(name: string, ms = 90_000): Promise<AdminInfo> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const a = readAdmin(name);
    if (a?.addr && a.pid === pidOf(name)) return a;
    if (!isRunning(name)) throw new Error(`${name} encerrou ao iniciar — veja ${logFile(name)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${name} não ficou pronto em ${ms / 1000} s — veja ${logFile(name)}`);
}

export async function adminCall(name: string, path: string, body?: object): Promise<any> {
  const a = readAdmin(name);
  if (!a || !isRunning(name)) throw new Error(`${name} não está rodando`);
  const res = await fetch(`http://127.0.0.1:${a.port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-admin-token': a.token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(180_000),
  });
  return res.json();
}

export const cmd = async (name: string, line: string): Promise<string> => (await adminCall(name, '/cmd', { line })).text;

/** Sobe N supernós: sn1 começa a rede, os outros entram por ele. */
export async function up(n: number, direct: boolean, onLine: (s: string) => void = () => {}) {
  const existing = names();
  if (existing.length) {
    onLine(`já existe um cluster (${existing.join(', ')}) — religando os parados`);
    for (const s of existing) if (!isRunning(s)) start(s);
    return;
  }
  create({ name: 'sn1', seeds: [], direct });
  start('sn1');
  onLine('sn1 iniciando (começa a rede)…');
  const a1 = await waitAdmin('sn1');
  onLine(`sn1 em ${a1.addr}`);
  for (let i = 2; i <= n; i++) {
    create({ name: `sn${i}`, seeds: [a1.addr], direct });
    start(`sn${i}`);
    onLine(`sn${i} iniciando (entra pelo sn1)…`);
  }
  for (let i = 2; i <= n; i++) {
    const a = await waitAdmin(`sn${i}`);
    onLine(`sn${i} em ${a.addr}`);
  }
}

export async function add(via: string, onLine: (s: string) => void = () => {}): Promise<string> {
  const viaAdmin = readAdmin(via);
  if (!viaAdmin || !isRunning(via)) throw new Error(`${via} não está rodando`);
  const name = nextName();
  create({ name, seeds: [viaAdmin.addr], direct: readConf(via).direct });
  start(name);
  onLine(`${name} iniciando (entra pelo ${via})…`);
  const a = await waitAdmin(name);
  onLine(`${name} em ${a.addr}`);
  return name;
}

export function down(): string[] {
  return names().filter((n) => stop(n));
}

// ------------------------------------------------------------------ apagar (debug)

/** Remove uma pasta tentando de novo: o tor.exe do supernó leva alguns segundos para soltar os arquivos. */
async function rmRetry(path: string, ms = 45_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (e) {
      if (Date.now() > end) throw new Error(`não consegui apagar ${path}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

/** Para (se estiver rodando) e apaga a pasta do supernó: banco, chave, .onion e log. */
export async function remove(name: string) {
  if (!names().includes(name)) throw new Error(`${name} não existe`);
  stop(name);
  await rmRetry(dirOf(name));
}

/** Para todos e apaga a pasta cluster/ inteira. */
export async function resetAll() {
  down();
  await rmRetry(CLUSTER);
}

// ------------------------------------------------------------------ explorar bancos (só leitura)

const dbPath = (name: string) => join(dirOf(name), 'data', 'supernode.db');

function withDb<T>(name: string, fn: (db: DatabaseSync) => T): T {
  const p = dbPath(name);
  if (!existsSync(p)) throw new Error(`${name} ainda não tem banco`);
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const show = (v: unknown): unknown => {
  if (v instanceof Uint8Array) return `<${v.length} bytes>`;
  if (typeof v === 'string' && v.length > 300) return `${v.slice(0, 300)}… (${v.length} caracteres)`;
  return v;
};

export function dbTables(name: string) {
  return withDb(name, (db) =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => ({
      name: t.name,
      rows: (db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n,
    })),
  );
}

export function dbRows(name: string, table: string, offset = 0, filter = '', limit = 50) {
  return withDb(name, (db) => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    if (!tables.includes(table)) throw new Error('tabela desconhecida');
    const cols = (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
    const where = filter ? `WHERE ${cols.map((c) => `CAST("${c}" AS TEXT) LIKE ?`).join(' OR ')}` : '';
    const params = filter ? cols.map(() => `%${filter}%`) : [];
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM "${table}" ${where}`).get(...params) as { n: number }).n;
    const rows = db
      .prepare(`SELECT * FROM "${table}" ${where} LIMIT ? OFFSET ?`)
      .all(...params, Math.min(limit, 200), Math.max(0, offset)) as Record<string, unknown>[];
    return { cols, total, offset, rows: rows.map((r) => Object.fromEntries(cols.map((c) => [c, show(r[c])]))) };
  });
}

/** Chave pública do supernó (para calcular quem deveria guardar cada registro). Só no cluster local. */
function nodeKeyOf(name: string): string | null {
  const f = join(dirOf(name), 'data', 'identity.json');
  if (!existsSync(f)) return null;
  return b64(publicKey(unb64(JSON.parse(readFileSync(f, 'utf8')).root)));
}

type Holding = { entry: number; deleted: number; head: number | null; backup: boolean; handoff: boolean };

/**
 * Visão geral de todos os bancos: por autor, o que cada supernó guarda e quem DEVERIA guardar
 * (os K=3 mais próximos entre os supernós rodando — ou entre todos, se nenhum estiver rodando).
 */
export function dbOverview(filter = '') {
  const nodes = names().filter((n) => existsSync(dbPath(n)));
  const ids = new Map<string, Buffer>();
  for (const n of nodes) {
    const k = nodeKeyOf(n);
    if (k) ids.set(n, nodeId(k));
  }
  const running = [...ids.keys()].filter(isRunning);
  const candidates = running.length ? running : [...ids.keys()];
  const per = new Map<string, Map<string, Holding>>();
  const counts: Record<string, number> = {};
  for (const n of nodes) {
    let rows: { type: string; author: string; ver: number; deleted: number; handoff: number; dkey: string }[] = [];
    try {
      rows = withDb(n, (db) =>
        db
          .prepare('SELECT type, author, ver, deleted, dkey, unresp_since IS NOT NULL AS handoff FROM dht_records WHERE author LIKE ?')
          .all(`${filter}%`) as typeof rows,
      );
    } catch {
      continue;
    }
    counts[n] = rows.length;
    for (const r of rows) {
      // Cada chave do DHT tem seus responsáveis: log (head + entradas), backup, perfil, nome, cartão, imagem.
      const kind = r.type === 'head' || r.type === 'entry' ? 'log' : r.type;
      const group = `${r.author}|${kind}|${r.dkey}`;
      const a = per.get(group) ?? new Map<string, Holding>();
      const s = a.get(n) ?? { entry: 0, deleted: 0, head: null, backup: false, handoff: false };
      if (r.type === 'entry') {
        s.entry++;
        s.deleted += r.deleted;
      } else if (r.type === 'head') s.head = r.ver;
      else s.backup = true; // "tem o registro" (backup, perfil, nome, cartão, imagem)
      if (r.handoff) s.handoff = true;
      a.set(n, s);
      per.set(group, a);
    }
  }
  const authors = [...per.entries()].map(([group, m]) => {
    const [author, kind, dkey] = group.split('|');
    const key = Buffer.from(dkey, 'hex');
    const expected = candidates
      .slice()
      .sort((x, y) => cmpDist(key, ids.get(x)!, ids.get(y)!))
      .slice(0, 3);
    const holding = [...m.keys()];
    return {
      author,
      kind,
      expected,
      holders: Object.fromEntries(m.entries()),
      missing: expected.filter((n) => !holding.includes(n)),
      extra: holding.filter((n) => !expected.includes(n)),
    };
  });
  authors.sort((a, b) => b.missing.length + b.extra.length - (a.missing.length + a.extra.length) || a.author.localeCompare(b.author));
  return { nodes: nodes.map((n) => ({ name: n, running: isRunning(n), records: counts[n] ?? 0 })), candidates, basis: running.length ? 'rodando' : 'todos', authors };
}
