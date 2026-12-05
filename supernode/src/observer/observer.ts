import type { DatabaseSync } from 'node:sqlite';

import { b64, randomBytes, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { readLogFrom, type LogRead } from '../net/network.ts';
import { challengeBytes, checkNodeRecord, nodeId, type NodeRecord } from '../net/nodeRecord.ts';
import { dhtKey, logLabel } from '../net/records.ts';
import type { Transport } from '../net/transport.ts';
import { cmpDist, xor } from '../net/xor.ts';

/**
 * Observador da rede (Fase 5.0c): painel SÓ LEITURA para a rede de produção.
 *
 * Não é supernó: não entra na rede, não guarda dados de ninguém, só fala o que qualquer app fala
 * (net.seeds, net.find_node, net.challenge, net.status, rec.get/log.get). Explora DEVAGAR, com orçamento fixo
 * (um "passo" por intervalo), e guarda o que viu num cache. Abrir o painel só lê esse cache.
 *
 * Grafo "quem conhece quem": cada lista de supernós que um supernó devolve (net.seeds, net.find_node) vira
 * arestas dele para os da lista. "Explorar" um supernó pede a ele os vizinhos ativos (net.seeds, até 31).
 *
 * Tamanho da rede: estimado pela distância XOR até os mais próximos de IDs aleatórios. Com N supernós
 * espalhados uniformemente, o i-ésimo mais próximo fica, em média, a i/(N+1) do espaço → N ≈ i/d_i − 1.
 */
export type ObsNode = {
  key: string;
  name: string;
  addr: string;
  ver: string;
  firstSeen: number;
  lastSeen: number;
  alive: boolean | null;
  lastCheck: number | null;
  /** Tempo da última resposta ao teste de vida (ms, pelo Tor inclui o circuito). */
  rtt: number | null;
  exploredAt: number | null;
  /** Último net.status (null: nunca pedido ou supernó antigo, sem net.status). */
  status: Record<string, unknown> | null;
  statusAt: number | null;
  /** Testes de vida nas últimas 24 h: quantos e quantos ok. */
  checks24h: { n: number; ok: number };
};

export type ObsEdge = { a: string; b: string; seen: number };
/** `b` pediu entrada em `a` e estava em quarentena lá (desde `since`, sai por volta de `until`). */
export type ObsPending = { a: string; b: string; since: number; until: number; seen: number };
/** Uma fila de quarentena vista há mais que isto não vale mais (o supernó já pode ter sido promovido ou removido). */
const PENDING_FRESH_MS = 2 * 3600e3;

export type ObserverOpts = {
  db: DatabaseSync;
  transport: Transport;
  seeds: string[];
  allowDirect: boolean;
  k?: number;
  alpha?: number;
  checksPerStep?: number;
  now?: () => number;
  log?: (s: string) => void;
};

const SAMPLE_KEEP = 300;
const SAMPLE_MAX_AGE_MS = 6 * 3600e3;
const CHECKS_KEEP_MS = 7 * 86400e3;
const NEAREST = 8;
/** net.seeds devolve o próprio + até 31 vizinhos: com menos que isso, a lista está completa. */
const SEEDS_MAX = 32;

/** Rótulos dos registros que dá para ler pelo observador (mesmos do supernó, ver net/records.ts). */
export const REC_LABEL: Record<string, (author: string) => string> = {
  head: (a) => logLabel(a),
  profile: (a) => `profile:${a}`,
  card: (a) => `card:${a}`,
  backup: (a) => `backup:${a}`,
};

export class Observer {
  private readonly now: () => number;
  private readonly k: number;
  private readonly alpha: number;
  private readonly log: (s: string) => void;
  lastStep: { at: number; text: string } | null = null;

  constructor(private readonly o: ObserverOpts) {
    this.now = o.now ?? Date.now;
    this.k = o.k ?? 3;
    this.alpha = o.alpha ?? 3;
    this.log = o.log ?? (() => {});
    o.db.exec(`
      CREATE TABLE IF NOT EXISTS obs_nodes (
        key TEXT PRIMARY KEY NOT NULL,
        rec TEXT NOT NULL,
        name TEXT NOT NULL,
        addr TEXT NOT NULL,
        ver TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        alive INTEGER,
        last_check INTEGER
      );
      CREATE TABLE IF NOT EXISTS obs_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        dists TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS obs_edges (
        a TEXT NOT NULL,
        b TEXT NOT NULL,
        seen INTEGER NOT NULL,
        PRIMARY KEY (a, b)
      );
      CREATE TABLE IF NOT EXISTS obs_checks (
        key TEXT NOT NULL,
        at INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        rtt INTEGER
      );
      CREATE INDEX IF NOT EXISTS obs_checks_key ON obs_checks (key, at);
      -- Fila de quarentena que cada supernó informou (net.pending): a pediu entrada, b está em quarentena em a.
      CREATE TABLE IF NOT EXISTS obs_pending (
        a TEXT NOT NULL,
        b TEXT NOT NULL,
        since INTEGER NOT NULL,
        until INTEGER NOT NULL,
        seen INTEGER NOT NULL,
        PRIMARY KEY (a, b)
      );
    `);
    // Cache de versões anteriores do observador: acrescenta as colunas novas.
    const cols = new Set((o.db.prepare('PRAGMA table_info(obs_nodes)').all() as { name: string }[]).map((c) => c.name));
    for (const [c, t] of [
      ['rtt', 'INTEGER'],
      ['explored_at', 'INTEGER'],
      ['status', 'TEXT'],
      ['status_at', 'INTEGER'],
    ]) {
      if (!cols.has(c)) o.db.exec(`ALTER TABLE obs_nodes ADD COLUMN ${c} ${t}`);
    }
  }

  // ---------------------------------------------------------------- cache

  private upsert(rec: NodeRecord) {
    const now = this.now();
    const cur = this.o.db.prepare('SELECT rec FROM obs_nodes WHERE key = ?').get(rec.key) as { rec: string } | undefined;
    const newer = !cur || (JSON.parse(cur.rec) as NodeRecord).ts <= rec.ts;
    this.o.db
      .prepare(
        `INSERT INTO obs_nodes (key, rec, name, addr, ver, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET last_seen = excluded.last_seen` +
          (newer ? ', rec = excluded.rec, name = excluded.name, addr = excluded.addr, ver = excluded.ver' : ''),
      )
      .run(rec.key, JSON.stringify(rec), rec.name, rec.addr, rec.ver, now, now);
  }

  /** `from` devolveu `list`: ele conhece cada um deles. `complete`: a lista é tudo que ele conhece (apaga o resto). */
  private edges(from: string, list: NodeRecord[], complete = false) {
    const now = this.now();
    const put = this.o.db.prepare('INSERT INTO obs_edges (a, b, seen) VALUES (?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET seen = excluded.seen');
    const keys = list.map((r) => r.key).filter((k) => k !== from);
    for (const k of keys) put.run(from, k, now);
    if (complete) {
      const old = this.o.db.prepare('SELECT b FROM obs_edges WHERE a = ?').all(from) as { b: string }[];
      const del = this.o.db.prepare('DELETE FROM obs_edges WHERE a = ? AND b = ?');
      for (const o of old) if (!keys.includes(o.b)) del.run(from, o.b);
    }
  }

  private records(): NodeRecord[] {
    return (this.o.db.prepare('SELECT rec FROM obs_nodes').all() as { rec: string }[]).map((r) => JSON.parse(r.rec) as NodeRecord);
  }

  private rec(key: string): NodeRecord {
    const row = this.o.db.prepare('SELECT rec FROM obs_nodes WHERE key = ?').get(key) as { rec: string } | undefined;
    if (!row) throw new Error('supernó desconhecido');
    return JSON.parse(row.rec) as NodeRecord;
  }

  nodes(): ObsNode[] {
    const since = this.now() - 86400e3;
    const checks = new Map(
      (
        this.o.db.prepare('SELECT key, COUNT(*) AS n, SUM(ok) AS ok FROM obs_checks WHERE at >= ? GROUP BY key').all(since) as {
          key: string;
          n: number;
          ok: number;
        }[]
      ).map((r) => [r.key, { n: r.n, ok: r.ok }]),
    );
    return (
      this.o.db
        .prepare('SELECT key, name, addr, ver, first_seen, last_seen, alive, last_check, rtt, explored_at, status, status_at FROM obs_nodes ORDER BY name')
        .all() as {
        key: string;
        name: string;
        addr: string;
        ver: string;
        first_seen: number;
        last_seen: number;
        alive: number | null;
        last_check: number | null;
        rtt: number | null;
        explored_at: number | null;
        status: string | null;
        status_at: number | null;
      }[]
    ).map((r) => ({
      key: r.key,
      name: r.name,
      addr: r.addr,
      ver: r.ver,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      alive: r.alive === null ? null : r.alive === 1,
      lastCheck: r.last_check,
      rtt: r.rtt,
      exploredAt: r.explored_at,
      status: r.status ? (JSON.parse(r.status) as Record<string, unknown>) : null,
      statusAt: r.status_at,
      checks24h: checks.get(r.key) ?? { n: 0, ok: 0 },
    }));
  }

  edgeList(): ObsEdge[] {
    return this.o.db.prepare('SELECT a, b, seen FROM obs_edges').all() as ObsEdge[];
  }

  /** Filas de quarentena recentes; quem já virou vizinho ativo de `a` (aresta a→b mais nova) sai da fila. */
  pendingList(): ObsPending[] {
    const rows = this.o.db.prepare('SELECT a, b, since, until, seen FROM obs_pending WHERE seen >= ?').all(this.now() - PENDING_FRESH_MS) as ObsPending[];
    const edges = new Map(this.edgeList().map((e) => [`${e.a}|${e.b}`, e.seen]));
    return rows.filter((p) => !((edges.get(`${p.a}|${p.b}`) ?? 0) > p.seen));
  }

  /**
   * Fila de quarentena de um supernó (net.pending). Os registros vêm assinados e são conferidos; quem está na fila
   * entra no cache (é um supernó de verdade, só ainda não aprovado). Supernó antigo, sem net.pending: null.
   */
  async fetchPending(key: string): Promise<{ name: string; sinceS: number; leftS: number; key: string }[] | null> {
    const rec = this.rec(key);
    let res: any;
    try {
      res = await this.o.transport.call(rec.addr, 'net.pending', {});
    } catch (e) {
      if (/desconhecida/.test((e as Error).message)) return null;
      throw e;
    }
    const now = this.now();
    const out: { name: string; sinceS: number; leftS: number; key: string }[] = [];
    for (const raw of Array.isArray(res?.nodes) ? res.nodes.slice(0, 32) : []) {
      try {
        const r = checkNodeRecord(raw?.rec, this.o.allowDirect);
        const sinceS = Math.max(0, Number(raw.sinceS) || 0);
        const leftS = Math.max(0, Number(raw.leftS) || 0);
        out.push({ name: r.name, sinceS, leftS, key: r.key });
        this.upsert(r);
        this.o.db
          .prepare('INSERT INTO obs_pending (a, b, since, until, seen) VALUES (?, ?, ?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET since = excluded.since, until = excluded.until, seen = excluded.seen')
          .run(key, r.key, now - sinceS * 1000, now + leftS * 1000, now);
      } catch {
        /* registro inválido: ignora */
      }
    }
    // A lista é completa (até 32): quem saiu dela foi promovido ou removido.
    const keep = new Set(out.map((x) => x.key));
    for (const o of this.o.db.prepare('SELECT b FROM obs_pending WHERE a = ?').all(key) as { b: string }[]) {
      if (!keep.has(o.b)) this.o.db.prepare('DELETE FROM obs_pending WHERE a = ? AND b = ?').run(key, o.b);
    }
    return out;
  }

  /** Acha um supernó do cache por nome, começo da chave ou começo do .onion. */
  resolve(ref: string): ObsNode {
    const r = ref.trim().replace(/\.onion$/, '');
    if (!r) throw new Error('informe um supernó (nome, chave ou .onion)');
    const all = this.nodes();
    const exact = all.filter((n) => n.name === r || n.key === r || n.addr === r);
    if (exact.length === 1) return exact[0];
    const pre = all.filter((n) => n.name.toLowerCase().startsWith(r.toLowerCase()) || n.key.startsWith(r) || n.addr.startsWith(r));
    if (pre.length === 1) return pre[0];
    const has = pre.length ? pre : all.filter((n) => n.name.toLowerCase().includes(r.toLowerCase()));
    if (has.length === 1) return has[0];
    if (!has.length) throw new Error(`nenhum supernó conhecido bate com "${ref}"`);
    throw new Error(`"${ref}" é ambíguo: ${has.map((n) => `${n.name} (${n.key.slice(0, 6)})`).join(', ')} — use o começo da chave`);
  }

  /** Tira do cache (só do observador; a rede não muda). */
  forget(keys: string[]) {
    for (const k of keys) {
      this.o.db.prepare('DELETE FROM obs_pending WHERE a = ? OR b = ?').run(k, k);
      this.o.db.prepare('DELETE FROM obs_nodes WHERE key = ?').run(k);
      this.o.db.prepare('DELETE FROM obs_edges WHERE a = ? OR b = ?').run(k, k);
      this.o.db.prepare('DELETE FROM obs_checks WHERE key = ?').run(k);
    }
  }

  /** Fora do ar no último teste e sem aparecer em nenhuma lista há mais de `ms` (padrão 3 dias). */
  staleDead(ms = 3 * 86400e3): ObsNode[] {
    const now = this.now();
    return this.nodes().filter((n) => n.alive === false && now - n.lastSeen > ms);
  }

  // ---------------------------------------------------------------- rede (orçamento pequeno)

  private parseList(res: any): NodeRecord[] {
    const out: NodeRecord[] = [];
    for (const raw of Array.isArray(res?.nodes) ? res.nodes.slice(0, 32) : []) {
      try {
        out.push(checkNodeRecord(raw, this.o.allowDirect));
      } catch {
        /* registro inválido: ignora */
      }
    }
    return out;
  }

  private async bootstrap() {
    for (const addr of this.o.seeds) {
      try {
        const list = this.parseList(await this.o.transport.call(addr, 'net.seeds', { n: SEEDS_MAX }));
        list.forEach((r) => this.upsert(r));
        // O primeiro da lista é a própria semente.
        if (list.length && list[0].addr === addr) this.edges(list[0].key, list.slice(1), list.length < SEEDS_MAX);
        if (list.length) return;
      } catch (e) {
        this.log(`semente ${addr.slice(0, 8)}… sem resposta (${(e as Error).message})`);
      }
    }
  }

  /** Busca iterativa por `target`; devolve os registros vistos, do mais próximo ao mais distante. */
  async lookup(target: Buffer): Promise<NodeRecord[]> {
    const cand = new Map<string, NodeRecord>();
    const byDist = () => [...cand.values()].sort((a, b) => cmpDist(target, nodeId(a.key), nodeId(b.key)));
    for (const r of this.records()) cand.set(r.key, r);
    for (const r of byDist().slice(NEAREST)) cand.delete(r.key);
    const asked = new Set<string>();
    for (let round = 0; round < 8; round++) {
      const batch = byDist()
        .filter((r) => !asked.has(r.key))
        .slice(0, this.alpha);
      if (!batch.length) break;
      await Promise.all(
        batch.map(async (r) => {
          asked.add(r.key);
          try {
            const list = this.parseList(await this.o.transport.call(r.addr, 'net.find_node', { target: target.toString('hex') }));
            this.upsert(r);
            for (const x of list) {
              this.upsert(x);
              if (!cand.has(x.key)) cand.set(x.key, x);
            }
            this.edges(r.key, list);
          } catch {
            /* sem resposta: não conta como visto agora */
          }
        }),
      );
      if (byDist()
        .slice(0, this.k)
        .every((r) => asked.has(r.key))) break;
    }
    return byDist();
  }

  /** Desafio assinado: o supernó responde no endereço que diz ter e com a chave que diz ter? */
  async checkAlive(key: string): Promise<boolean> {
    const rec = this.rec(key);
    let ok = false;
    const t0 = Date.now();
    try {
      const nonce = b64(randomBytes(24));
      const r = await this.o.transport.call(rec.addr, 'net.challenge', { nonce });
      const got = checkNodeRecord(r?.rec, this.o.allowDirect);
      ok = got.key === rec.key && got.addr === rec.addr && verifyEd25519(unb64(rec.key), challengeBytes(nonce, rec.addr), unb64(String(r.sig)));
      if (ok) this.upsert(got);
    } catch {
      ok = false;
    }
    const rtt = ok ? Date.now() - t0 : null;
    const now = this.now();
    this.o.db.prepare('UPDATE obs_nodes SET alive = ?, last_check = ?, rtt = COALESCE(?, rtt) WHERE key = ?').run(ok ? 1 : 0, now, rtt, key);
    this.o.db.prepare('INSERT INTO obs_checks (key, at, ok, rtt) VALUES (?, ?, ?, ?)').run(key, now, ok ? 1 : 0, rtt);
    this.o.db.prepare('DELETE FROM obs_checks WHERE at < ?').run(now - CHECKS_KEEP_MS);
    return ok;
  }

  /**
   * Acrescentar pelo endereço: o mesmo desafio assinado do teste de vida, sem precisar que outro supernó o tenha
   * passado adiante (ex.: supernó novo ainda em quarentena). Só entra no cache se a assinatura conferir.
   */
  async addByAddr(raw: string): Promise<{ name: string; key: string; isNew: boolean; rtt: number }> {
    const addr = raw.trim().replace(/^(ws|http)s?:\/\//, '').replace(/\/.*$/, '').replace(/\.onion$/, '');
    const nonce = b64(randomBytes(24));
    const t0 = Date.now();
    const r = await this.o.transport.call(addr, 'net.challenge', { nonce });
    const rec = checkNodeRecord(r?.rec, this.o.allowDirect);
    if (rec.addr !== addr) throw new Error(`o supernó diz morar em ${rec.addr}, não em ${addr}`);
    if (!verifyEd25519(unb64(rec.key), challengeBytes(nonce, rec.addr), unb64(String(r.sig)))) throw new Error('assinatura do desafio não confere');
    const rtt = Date.now() - t0;
    const isNew = !this.o.db.prepare('SELECT 1 FROM obs_nodes WHERE key = ?').get(rec.key);
    this.upsert(rec);
    const now = this.now();
    this.o.db.prepare('UPDATE obs_nodes SET alive = 1, last_check = ?, rtt = ? WHERE key = ?').run(now, rtt, rec.key);
    this.o.db.prepare('INSERT INTO obs_checks (key, at, ok, rtt) VALUES (?, ?, 1, ?)').run(rec.key, now, rtt);
    return { name: rec.name, key: rec.key, isNew, rtt };
  }

  /**
   * Explorar: pede ao supernó os vizinhos ativos dele (net.seeds, o mesmo que o app pede para entrar).
   * Até 31 vizinhos numa chamada; com mais que isso, completa com uma busca pelo próprio ID dele.
   */
  async explore(key: string): Promise<{ name: string; neighbors: string[]; added: string[]; pending: string[] | null }> {
    const rec = this.rec(key);
    const before = new Set(this.records().map((r) => r.key));
    const list = this.parseList(await this.o.transport.call(rec.addr, 'net.seeds', { n: SEEDS_MAX })).filter((r) => r.key !== key);
    let all = list;
    if (list.length >= SEEDS_MAX - 1) {
      const near = this.parseList(await this.o.transport.call(rec.addr, 'net.find_node', { target: nodeId(key).toString('hex') }));
      all = [...new Map([...list, ...near].filter((r) => r.key !== key).map((r) => [r.key, r])).values()];
    }
    this.upsert(rec);
    all.forEach((r) => this.upsert(r));
    this.edges(key, all, list.length < SEEDS_MAX - 1);
    this.o.db.prepare('UPDATE obs_nodes SET explored_at = ? WHERE key = ?').run(this.now(), key);
    // Quem pediu entrada e está em quarentena nele (só observação; supernó antigo não tem net.pending).
    const pend = await this.fetchPending(key).catch(() => null);
    const after = new Set(this.records().map((r) => r.key));
    return {
      name: rec.name,
      neighbors: all.map((r) => r.name).sort(),
      added: [...after].filter((k) => !before.has(k)).map((k) => this.rec(k).name).sort(),
      pending: pend ? pend.map((p) => p.name).sort() : null,
    };
  }

  /** net.status: resumo público (vizinhos, registros, faixa de apps). Supernó antigo não tem: devolve null. */
  async fetchStatus(key: string): Promise<Record<string, unknown> | null> {
    const rec = this.rec(key);
    let st: Record<string, unknown> | null;
    try {
      const r = await this.o.transport.call(rec.addr, 'net.status', {});
      st = r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
    } catch (e) {
      if (!/desconhecida/.test((e as Error).message)) throw e;
      st = null;
    }
    this.o.db.prepare('UPDATE obs_nodes SET status = ?, status_at = ? WHERE key = ?').run(st ? JSON.stringify(st) : null, this.now(), key);
    return st;
  }

  /** Um passo de exploração: 1 busca por ID aleatório + teste de vida dos mais antigos sem checagem. */
  async step(): Promise<string> {
    // Supernó que sumiu há 7 dias sai do cache sozinho.
    this.forget(this.staleDead(7 * 86400e3).map((n) => n.key));
    if (!this.records().length) await this.bootstrap();
    if (!this.records().length) return this.done('nenhum supernó conhecido (sementes sem resposta)');
    const target = randomBytes(32);
    const seen = await this.lookup(target);
    const dists = seen.slice(0, NEAREST).map((r) => fraction(xor(target, nodeId(r.key))));
    if (dists.length) {
      this.o.db.prepare('INSERT INTO obs_samples (at, dists) VALUES (?, ?)').run(this.now(), JSON.stringify(dists));
      this.o.db.prepare('DELETE FROM obs_samples WHERE id <= (SELECT MAX(id) FROM obs_samples) - ?').run(SAMPLE_KEEP);
    }
    const stale = this.o.db
      .prepare('SELECT key FROM obs_nodes ORDER BY COALESCE(last_check, 0) LIMIT ?')
      .all(this.o.checksPerStep ?? 2) as { key: string }[];
    const alive = [];
    for (const s of stale) alive.push(await this.checkAlive(s.key));
    // Status (net.status) de 1 supernó vivo por passo, o mais desatualizado: a aba Status se mantém sozinha.
    const st = this.o.db.prepare('SELECT key FROM obs_nodes WHERE alive = 1 ORDER BY COALESCE(status_at, 0) LIMIT 1').get() as { key: string } | undefined;
    if (st) await this.fetchStatus(st.key).catch(() => {});
    return this.done(`busca aleatória: ${seen.length} supernó(s) vistos; teste de vida: ${alive.filter(Boolean).length}/${alive.length} ok`);
  }

  private done(text: string) {
    this.lastStep = { at: this.now(), text };
    this.log(text);
    return text;
  }

  /**
   * Divulgação de um supernó: pergunta a até `max` supernós vivos "quem você conhece mais perto do ID dele?".
   * Quem o conhece devolve ele mesmo (distância 0).
   */
  async propagation(key: string, max = 8): Promise<{ asked: string[]; know: string[]; dontKnow: string[]; failed: string[] }> {
    const id = nodeId(key);
    const others = this.nodes()
      .filter((n) => n.key !== key && n.alive !== false)
      .slice(0, max);
    const recs = this.records();
    const know: string[] = [];
    const dontKnow: string[] = [];
    const failed: string[] = [];
    await Promise.all(
      others.map(async (n) => {
        const rec = recs.find((r) => r.key === n.key)!;
        try {
          const list = this.parseList(await this.o.transport.call(rec.addr, 'net.find_node', { target: id.toString('hex') }));
          this.edges(rec.key, list);
          (list.some((r) => r.key === key) ? know : dontKnow).push(n.name);
        } catch {
          failed.push(n.name);
        }
      }),
    );
    return { asked: others.map((n) => n.name), know: know.sort(), dontKnow: dontKnow.sort(), failed: failed.sort() };
  }

  /** Os K supernós responsáveis por um rótulo (ex.: "mbox:<raiz>", "profile:<raiz>"), pela busca na rede. */
  async responsible(label: string): Promise<NodeRecord[]> {
    return (await this.lookup(dhtKey(label))).slice(0, this.k);
  }

  /** Um registro público (perfil, cartão, cabeça, backup) como cada um dos K responsáveis o tem. */
  async readRecord(type: string, author: string): Promise<{ node: string; rec: any; error?: string }[]> {
    const label = REC_LABEL[type];
    if (!label) throw new Error(`tipo inválido: ${type} (use ${Object.keys(REC_LABEL).join(', ')})`);
    const targets = await this.responsible(label(author));
    return Promise.all(
      targets.map(async (n) => {
        try {
          const r = await this.o.transport.call(n.addr, 'rec.get', { type, author });
          return { node: n.name, rec: r?.rec ?? null };
        } catch (e) {
          return { node: n.name, rec: null, error: (e as Error).message };
        }
      }),
    );
  }

  /** Saúde de um autor: o mesmo "ler" do admin (cabeça nos responsáveis, corrente conferida). */
  async author(author: string): Promise<LogRead> {
    const targets = await this.responsible(logLabel(author));
    return readLogFrom(targets, (n, op, args) => this.o.transport.call(n.addr, op, args), author, this.now());
  }

  // ---------------------------------------------------------------- estatísticas (só do cache)

  estimate(): { estimate: number | null; samples: number } {
    // Só amostras recentes: a rede de horas atrás (ou um cluster de testes antigo) não vale mais.
    const rows = this.o.db.prepare('SELECT dists FROM obs_samples WHERE at >= ?').all(this.now() - SAMPLE_MAX_AGE_MS) as { dists: string }[];
    const ests: number[] = [];
    for (const r of rows) {
      const d = JSON.parse(r.dists) as number[];
      d.forEach((x, i) => {
        if (x > 0) ests.push((i + 1) / x - 1);
      });
    }
    if (!ests.length) return { estimate: null, samples: rows.length };
    ests.sort((a, b) => a - b);
    return { estimate: Math.max(0, Math.round(ests[Math.floor(ests.length / 2)])), samples: rows.length };
  }

  /** Histórico de testes de vida de um supernó (mais recentes primeiro). */
  checks(key: string, limit = 50) {
    return this.o.db.prepare('SELECT at, ok, rtt FROM obs_checks WHERE key = ? ORDER BY at DESC LIMIT ?').all(key, limit) as {
      at: number;
      ok: number;
      rtt: number | null;
    }[];
  }

  /**
   * Linha do tempo de um supernó (só do cache, obs_checks): por hora, quantos testes, quantos ok e a mediana do
   * tempo de resposta. Horas sem teste ficam de fora (não é "fora do ar", é "não medido").
   */
  timeline(key: string, days = 7): { t: number; n: number; ok: number; rtt: number | null }[] {
    const since = this.now() - days * 86400e3;
    const rows = this.o.db.prepare('SELECT at, ok, rtt FROM obs_checks WHERE key = ? AND at >= ? ORDER BY at').all(key, since) as {
      at: number;
      ok: number;
      rtt: number | null;
    }[];
    const hours = new Map<number, { n: number; ok: number; rtts: number[] }>();
    for (const r of rows) {
      const h = Math.floor(r.at / 3600e3) * 3600e3;
      const b = hours.get(h) ?? { n: 0, ok: 0, rtts: [] };
      b.n++;
      b.ok += r.ok;
      if (r.rtt != null) b.rtts.push(r.rtt);
      hours.set(h, b);
    }
    return [...hours.entries()].map(([t, b]) => ({ t, n: b.n, ok: b.ok, rtt: median(b.rtts) }));
  }

  /** Registros guardados por supernó (do último net.status) e a mediana, para ver distribuição torta. */
  load(): { median: number | null; nodes: { key: string; name: string; records: number; bytes: number; ratio: number | null }[] } {
    const withSt = this.nodes().filter((n) => (n.status as any)?.records);
    const med = median(withSt.map((n) => (n.status as any).records.n as number));
    return {
      median: med,
      nodes: withSt
        .map((n) => {
          const r = (n.status as any).records;
          return { key: n.key, name: n.name, records: r.n as number, bytes: r.bytes as number, ratio: med ? Math.round((100 * r.n) / med) / 100 : null };
        })
        .sort((a, b) => b.records - a.records),
    };
  }

  /** Alertas calculados do cache (nada de rede). */
  alerts(): { level: 'critical' | 'warning' | 'info'; node: string | null; text: string }[] {
    const now = this.now();
    const out: { level: 'critical' | 'warning' | 'info'; node: string | null; text: string }[] = [];
    const nodes = this.nodes();
    for (const n of nodes) {
      if (n.alive === false) {
        const lastOk = this.o.db.prepare('SELECT MAX(at) AS t FROM obs_checks WHERE key = ? AND ok = 1').get(n.key) as { t: number | null };
        out.push({ level: 'critical', node: n.name, text: `fora do ar${lastOk.t ? ` (último ok há ${dur(now - lastOk.t)})` : ''}` });
      } else if (n.checks24h.n >= 5 && n.checks24h.ok / n.checks24h.n < 0.9) {
        out.push({ level: 'warning', node: n.name, text: `disponibilidade 24 h em ${Math.round((100 * n.checks24h.ok) / n.checks24h.n)}%` });
      }
      if (n.alive && n.rtt != null && n.rtt > 15_000) out.push({ level: 'warning', node: n.name, text: `resposta lenta (${Math.round(n.rtt / 1000)} s)` });
      const st = n.status as any;
      if (st?.peers?.probation >= 8) out.push({ level: 'warning', node: n.name, text: `${st.peers.probation} supernós em quarentena na tabela dele (muitos pedidos de entrada)` });
      else if (st?.peers?.probation > 0) out.push({ level: 'info', node: n.name, text: `${st.peers.probation} supernó(s) em quarentena na tabela dele` });
      if (st && st.joined === false) out.push({ level: 'warning', node: n.name, text: 'ainda não entrou na rede' });
      if (n.alive && n.statusAt && !n.status) out.push({ level: 'info', node: n.name, text: 'versão antiga (sem net.status)' });
    }
    // Rede partida: componentes do grafo visto (sem direção). Só vale com o grafo explorado.
    const comps = components(
      nodes.map((n) => n.key),
      this.edgeList(),
    );
    if (comps > 1 && nodes.every((n) => n.exploredAt || n.alive === false)) {
      out.push({ level: 'critical', node: null, text: `a rede vista está em ${comps} pedaços (supernós que não se alcançam)` });
    } else if (comps > 1) {
      out.push({ level: 'info', node: null, text: `o grafo visto tem ${comps} pedaços; explore os supernós para saber se é a rede ou falta de dados` });
    }
    const vers = new Set(nodes.map((n) => String((n.status as any)?.version ?? '')).filter(Boolean));
    if (vers.size > 1) out.push({ level: 'info', node: null, text: `${vers.size} versões do supernó na rede: ${[...vers].sort().join(', ')}` });
    const ld = this.load();
    for (const x of ld.nodes) if (ld.nodes.length >= 3 && x.ratio != null && x.ratio >= 3) out.push({ level: 'info', node: x.name, text: `guarda ${x.ratio}× a mediana de registros` });
    const rank = { critical: 0, warning: 1, info: 2 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]);
  }

  /** Retrato para exportar: tudo que o observador sabe, sem nada de usuários (não há). */
  snapshot() {
    const st = this.state();
    return { kind: 'onyx-observer-snapshot', v: 1, at: this.now(), ...st, load: this.load() };
  }

  state() {
    const nodes = this.nodes();
    const now = this.now();
    const versions: Record<string, number> = {};
    for (const n of nodes) versions[n.ver] = (versions[n.ver] ?? 0) + 1;
    return {
      now,
      seen: nodes.length,
      alive: nodes.filter((n) => n.alive === true).length,
      dead: nodes.filter((n) => n.alive === false).length,
      unchecked: nodes.filter((n) => n.alive === null).length,
      ...this.estimate(),
      versions,
      lastStep: this.lastStep,
      nodes,
      edges: this.edgeList(),
      pending: this.pendingList(),
      alerts: this.alerts(),
    };
  }
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

const dur = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
};

/** Quantos pedaços (componentes, sem direção) o grafo tem. */
export function components(keys: string[], edges: { a: string; b: string }[]): number {
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (x: string): string => {
    const p = parent.get(x)!;
    if (p === x) return x;
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  for (const e of edges) if (parent.has(e.a) && parent.has(e.b)) parent.set(find(e.a), find(e.b));
  return new Set(keys.map(find)).size;
}

/** Distância XOR como fração do espaço [0, 1) (48 bits de precisão bastam). */
const fraction = (d: Buffer) => d.readUIntBE(0, 6) / 2 ** 48;
