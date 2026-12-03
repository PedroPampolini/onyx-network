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
 * (net.seeds, net.find_node, net.challenge, rec.get/log.get). Explora DEVAGAR, com orçamento fixo
 * (um "passo" por intervalo), e guarda o que viu num cache. Abrir o painel só lê esse cache.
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
};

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
const NEAREST = 8;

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
    `);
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

  private records(): NodeRecord[] {
    return (this.o.db.prepare('SELECT rec FROM obs_nodes').all() as { rec: string }[]).map((r) => JSON.parse(r.rec) as NodeRecord);
  }

  nodes(): ObsNode[] {
    return (
      this.o.db.prepare('SELECT key, name, addr, ver, first_seen, last_seen, alive, last_check FROM obs_nodes ORDER BY name').all() as {
        key: string;
        name: string;
        addr: string;
        ver: string;
        first_seen: number;
        last_seen: number;
        alive: number | null;
        last_check: number | null;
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
    }));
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
        const list = this.parseList(await this.o.transport.call(addr, 'net.seeds', { n: 32 }));
        list.forEach((r) => this.upsert(r));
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
    const row = this.o.db.prepare('SELECT rec FROM obs_nodes WHERE key = ?').get(key) as { rec: string } | undefined;
    if (!row) throw new Error('supernó desconhecido');
    const rec = JSON.parse(row.rec) as NodeRecord;
    let ok = false;
    try {
      const nonce = b64(randomBytes(24));
      const r = await this.o.transport.call(rec.addr, 'net.challenge', { nonce });
      const got = checkNodeRecord(r?.rec, this.o.allowDirect);
      ok = got.key === rec.key && got.addr === rec.addr && verifyEd25519(unb64(rec.key), challengeBytes(nonce, rec.addr), unb64(String(r.sig)));
      if (ok) this.upsert(got);
    } catch {
      ok = false;
    }
    this.o.db.prepare('UPDATE obs_nodes SET alive = ?, last_check = ? WHERE key = ?').run(ok ? 1 : 0, this.now(), key);
    return ok;
  }

  /** Um passo de exploração: 1 busca por ID aleatório + teste de vida dos mais antigos sem checagem. */
  async step(): Promise<string> {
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
          (list.some((r) => r.key === key) ? know : dontKnow).push(n.name);
        } catch {
          failed.push(n.name);
        }
      }),
    );
    return { asked: others.map((n) => n.name), know: know.sort(), dontKnow: dontKnow.sort(), failed: failed.sort() };
  }

  /** Saúde de um autor: o mesmo "ler" do admin (cabeça nos responsáveis, corrente conferida). */
  async author(author: string): Promise<LogRead> {
    const key = dhtKey(logLabel(author));
    const targets = (await this.lookup(key)).slice(0, this.k);
    return readLogFrom(targets, (n, op, args) => this.o.transport.call(n.addr, op, args), author, this.now());
  }

  // ---------------------------------------------------------------- estatísticas (só do cache)

  estimate(): { estimate: number | null; samples: number } {
    const rows = this.o.db.prepare('SELECT dists FROM obs_samples').all() as { dists: string }[];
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
    };
  }
}

/** Distância XOR como fração do espaço [0, 1) (48 bits de precisão bastam). */
const fraction = (d: Buffer) => d.readUIntBE(0, 6) / 2 ** 48;
