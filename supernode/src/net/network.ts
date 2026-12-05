import type { DatabaseSync } from 'node:sqlite';

import { log } from '../log.ts';
import { b64, randomBytes, signEd25519, unb64, verifyEd25519 } from '../protocol/crypto.ts';
import { challengeBytes, checkNodeRecord, label, NetError, nodeId, type NodeRecord } from './nodeRecord.ts';
import { checkRec, dhtKey, logLabel, RecError, type Rec, type RecInfo } from './records.ts';
import { isValidName, normalizeName, TagError, TagVerifier } from './tag.ts';
import type { RecordStore, SyncItem } from './store.ts';
import type { Transport } from './transport.ts';
import { bucketIndex, cmpDist, isHex32 } from './xor.ts';

/**
 * Rede de supernós (ADR 0020): Kademlia com entrada controlada.
 *
 * Entrada de um supernó novo (qualquer supernó serve de porta):
 *   net.join → checagem de volta (assina um desafio no endereço que informou) → quarentena (pings)
 *   → ativo → net.announce aos outros, e cada um refaz a checagem por conta própria.
 * Limites: entradas por janela (no total), por anunciante, e descobertas por janela.
 * Quem para de responder por `deadAfterMs` sai da tabela e os registros dele são re-replicados.
 *
 * Toda conversa entre supernós é anônima: nada depende de "quem pediu", só de assinaturas.
 */
export type NetTiming = {
  probationMs: number;
  pingEveryMs: number;
  deadAfterMs: number;
  syncEveryMs: number;
  graceMs: number;
  joinCooldownMs: number;
  joinRetryMs: number;
  rpcTimeoutMs: number;
  limitWindowMs: number;
};
export type NetLimits = { joinsPerWindow: number; perAnnouncerPerWindow: number; discoverPerWindow: number };

export const NET_PROFILES: Record<'prod' | 'test', { timing: NetTiming; limits: NetLimits }> = {
  prod: {
    timing: {
      probationMs: 60 * 60e3,
      pingEveryMs: 5 * 60e3,
      deadAfterMs: 24 * 3600e3,
      syncEveryMs: 10 * 60e3,
      graceMs: 24 * 3600e3,
      joinCooldownMs: 10 * 60e3,
      joinRetryMs: 2 * 60e3,
      rpcTimeoutMs: 60e3,
      limitWindowMs: 3600e3,
    },
    limits: { joinsPerWindow: 10, perAnnouncerPerWindow: 5, discoverPerWindow: 200 },
  },
  // Cluster de teste: tudo em minutos para dar para acompanhar no painel.
  test: {
    timing: {
      probationMs: 60e3,
      pingEveryMs: 15e3,
      deadAfterMs: 3 * 60e3,
      syncEveryMs: 30e3,
      graceMs: 5 * 60e3,
      joinCooldownMs: 20e3,
      joinRetryMs: 30e3,
      rpcTimeoutMs: 60e3,
      limitWindowMs: 5 * 60e3,
    },
    limits: { joinsPerWindow: 10, perAnnouncerPerWindow: 10, discoverPerWindow: 200 },
  },
};

type PeerState = 'probation' | 'active';
type Peer = { rec: NodeRecord; id: Buffer; state: PeerState; since: number; lastOk: number; fails: number; via: string };
export type JoinEvent = { at: number; who: string; result: string };

/** Resultado de ler um log pela rede (do head para trás, conferindo cada prev). */
export type LogRead = {
  nodes: { name: string; head: number | null; note: string }[];
  head: { seq: number; hash: string; from: string[] } | null;
  /** Em ordem de leitura: da cabeça (#N) para a primeira (#1). */
  entries: {
    seq: number;
    status: 'ok' | 'apagado' | 'faltando' | 'quebrado' | 'sem-elo';
    hash?: string;
    prev?: string;
    from?: string;
    kind?: string;
    text?: string;
    target?: string;
    ts?: number;
  }[];
  verified: boolean;
  notes: string[];
};

export type NetOpts = {
  self: NodeRecord;
  seed: Uint8Array;
  db: DatabaseSync;
  store: RecordStore;
  transport: Transport;
  seeds: string[];
  timing: NetTiming;
  limits: NetLimits;
  allowDirect: boolean;
  k?: number;
  alpha?: number;
  bucketSize?: number;
  now?: () => number;
  /** Extras públicos para net.status (versão, tempo no ar, faixa de apps conectados). Nada que identifique alguém. */
  status?: () => Record<string, unknown>;
};

/** Contagem de pessoas em faixa, nunca exata: abaixo de 5 não dá para saber se alguém específico está online. */
export function countBand(n: number): string {
  return n < 5 ? '<5' : n < 20 ? '5–19' : n < 100 ? '20–99' : n < 500 ? '100–499' : '500+';
}

const MAX_SYNC_ITEMS = 300;
const MAX_PUSH_CHARS = 400 * 1024;

export class Network {
  readonly self: NodeRecord;
  readonly selfId: Buffer;
  readonly k: number;
  private readonly alpha: number;
  private readonly bucketSize: number;
  private readonly now: () => number;
  private peers = new Map<string, Peer>();
  private events: JoinEvent[] = [];
  private admissions: { at: number; kind: 'join' | 'announce' | 'discover'; by: string }[] = [];
  private lastAttempt = new Map<string, number>();
  private checking = new Set<string>();
  private timers: NodeJS.Timeout[] = [];
  private busy = { ping: false, sync: false, join: false };
  private readonly tags = new TagVerifier();
  /** Quando este supernó conseguiu pedir entrada (ou é o primeiro da rede). */
  joinedAt: number | null = null;
  joinedVia = '';
  /** Leituras anônimas recentes (só contagem, sem identificar ninguém). */
  readonly reads: number[] = [];

  constructor(private readonly o: NetOpts) {
    this.self = o.self;
    this.selfId = nodeId(o.self.key);
    this.k = o.k ?? 3;
    this.alpha = o.alpha ?? 3;
    this.bucketSize = o.bucketSize ?? 8;
    this.now = o.now ?? Date.now;
    o.db.exec(`
      CREATE TABLE IF NOT EXISTS net_peers (
        key TEXT PRIMARY KEY NOT NULL,
        rec TEXT NOT NULL,
        state TEXT NOT NULL,
        since INTEGER NOT NULL,
        last_ok INTEGER NOT NULL,
        via TEXT NOT NULL
      );
    `);
    for (const r of o.db.prepare('SELECT rec, state, since, last_ok, via FROM net_peers').all() as {
      rec: string;
      state: PeerState;
      since: number;
      last_ok: number;
      via: string;
    }[]) {
      try {
        const rec = checkNodeRecord(JSON.parse(r.rec), o.allowDirect);
        if (rec.key === this.self.key) continue;
        this.peers.set(rec.key, { rec, id: nodeId(rec.key), state: r.state, since: r.since, lastOk: r.last_ok, fails: 0, via: r.via });
      } catch {
        /* registro antigo inválido: ignora */
      }
    }
  }

  // ---------------------------------------------------------------- ciclo de vida

  start() {
    const every = (ms: number, fn: () => Promise<void>) => {
      const t = setInterval(() => void fn().catch((e) => log.warn(`rede: ${(e as Error).message}`)), ms);
      t.unref();
      this.timers.push(t);
    };
    every(this.o.timing.joinRetryMs, () => this.tryJoin());
    every(this.o.timing.pingEveryMs, () => this.pingAll());
    every(this.o.timing.syncEveryMs, () => this.syncTick());
    void this.tryJoin().catch((e) => log.warn(`rede: ${(e as Error).message}`));
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  // ---------------------------------------------------------------- RPC (sessões anônimas)

  async handle(op: string, args: Record<string, unknown>): Promise<unknown> {
    switch (op) {
      case 'net.challenge': {
        const nonce = String(args.nonce ?? '');
        if (!/^[A-Za-z0-9_-]{22,64}$/.test(nonce)) throw new NetError('desafio inválido');
        return { rec: this.self, sig: b64(signEd25519(this.o.seed, challengeBytes(nonce, this.self.addr))) };
      }
      case 'net.join':
        return this.onJoin(args);
      case 'net.announce':
        return this.onAnnounce(args);
      case 'net.find_node': {
        if (!isHex32(args.target)) throw new NetError('alvo inválido');
        return { nodes: this.closest(Buffer.from(args.target, 'hex'), this.bucketSize, true) };
      }
      case 'net.status':
        return this.publicStatus();
      case 'net.pending': {
        // SÓ PARA OBSERVAÇÃO: quem pediu entrada e está em quarentena aqui. Não use para entrar na rede nem para
        // escolher vizinhos — supernó em quarentena ainda não foi aprovado (por isso não aparece em net.seeds).
        const now = this.now();
        const list = [...this.peers.values()]
          .filter((p) => p.state === 'probation')
          .sort((a, b) => a.since - b.since)
          .slice(0, 32);
        return { nodes: list.map((p) => ({ rec: p.rec, sinceS: Math.round((now - p.since) / 1000), leftS: Math.max(0, Math.round((p.since + this.o.timing.probationMs - now) / 1000)) })) };
      }
      case 'net.seeds': {
        const n = Math.min(Math.max(1, Number(args.n) || 8), 32);
        const act = this.activePeers().map((p) => p.rec);
        return { nodes: [this.self, ...shuffle(act).slice(0, n - 1)] };
      }
      case 'rec.put': {
        const info = checkRec(args.rec, this.now());
        const res = await this.putChecked(info);
        const responsible = this.closest(info.dkey, this.k, true).some((r) => r.key === this.self.key);
        return { ...res, responsible };
      }
      case 'rec.putMany': {
        const list = Array.isArray(args.recs) ? args.recs.slice(0, 100) : [];
        const results = [];
        for (const raw of list) {
          try {
            results.push(await this.putChecked(checkRec(raw, this.now())));
          } catch (e) {
            results.push({ stored: false, reason: e instanceof RecError || e instanceof TagError ? e.message : 'inválido' });
          }
        }
        return { results };
      }
      case 'name.search': {
        this.countRead();
        const name = normalizeName(String(args.name ?? ''));
        if (!isValidName(name)) throw new NetError('nome inválido');
        return { entries: this.o.store.names(dhtKey(`name:${name}`).toString('hex')) };
      }
      case 'refs.list': {
        this.countRead();
        const to = String(args.to ?? '');
        if (!/^[A-Za-z0-9_-]{43}$/.test(to)) throw new NetError('post inválido');
        return { refs: this.o.store.refs(dhtKey(`refs:${to}`).toString('hex')) };
      }
      case 'rec.blob': {
        this.countRead();
        return { rec: this.o.store.blob(String(args.hash ?? '')) };
      }
      case 'rec.get': {
        this.countRead();
        return { rec: this.o.store.get(String(args.type ?? ''), String(args.author ?? '')) };
      }
      case 'log.get': {
        this.countRead();
        return this.o.store.log(String(args.author ?? ''), Number(args.from) || 1, Number(args.limit) || 50);
      }
      case 'sync.offer': {
        const items = Array.isArray(args.items) ? (args.items.slice(0, MAX_SYNC_ITEMS) as SyncItem[]) : [];
        const clean = items.filter(
          (i) => i && typeof i.id === 'string' && typeof i.type === 'string' && typeof i.author === 'string' && typeof i.slot === 'string' && Number.isSafeInteger(i.ver),
        );
        return { want: this.o.store.want(clean) };
      }
      default:
        throw new NetError('operação desconhecida');
    }
  }

  /** Grava depois das conferências assíncronas (prova da tag de perfil/nome). */
  private async putChecked(info: RecInfo) {
    if (info.tagProof && !(await this.tags.check(info.rec.author, info.tagProof.name, info.tagProof.nonce, info.tagProof.tag))) {
      return { stored: false, reason: 'prova da tag não confere' };
    }
    return this.o.store.put(info, this.now());
  }

  private statusCache: { at: number; v: Record<string, unknown> } | null = null;

  /**
   * net.status (observador): resumo público e barato do supernó — guardado por 60 s, então pedir de novo não custa.
   * Só agregados: supernós vizinhos, registros guardados, leituras recentes (faixa) e o que `opts.status` acrescentar.
   */
  publicStatus(): Record<string, unknown> {
    const now = this.now();
    if (this.statusCache && now - this.statusCache.at < 60_000) return this.statusCache.v;
    const peers = [...this.peers.values()];
    const t = this.o.store.totals();
    while (this.reads.length && now - this.reads[0] > 10 * 60e3) this.reads.shift();
    const v = {
      name: this.self.name,
      ver: this.self.ver,
      joined: this.joinedAt != null,
      peers: { active: peers.filter((p) => p.state === 'active').length, probation: peers.filter((p) => p.state === 'probation').length },
      records: { n: t.n, bytes: t.bytes },
      reads10m: countBand(this.reads.length),
      ...(this.o.status?.() ?? {}),
      at: now,
    };
    this.statusCache = { at: now, v };
    return v;
  }

  private countRead() {
    const now = this.now();
    this.reads.push(now);
    while (this.reads.length && now - this.reads[0] > 10 * 60e3) this.reads.shift();
  }

  // ---------------------------------------------------------------- tabela

  activePeers(): Peer[] {
    return [...this.peers.values()].filter((p) => p.state === 'active');
  }

  /** Os `n` supernós ATIVOS mais próximos de `target` (incluindo este, se `withSelf`). */
  closest(target: Buffer, n: number, withSelf: boolean): NodeRecord[] {
    const list = this.activePeers().map((p) => ({ rec: p.rec, id: p.id }));
    if (withSelf) list.push({ rec: this.self, id: this.selfId });
    return list.sort((a, b) => cmpDist(target, a.id, b.id)).slice(0, n).map((x) => x.rec);
  }

  private persist(p: Peer) {
    this.o.db
      .prepare(
        `INSERT INTO net_peers (key, rec, state, since, last_ok, via) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET rec = excluded.rec, state = excluded.state, since = excluded.since, last_ok = excluded.last_ok, via = excluded.via`,
      )
      .run(p.rec.key, JSON.stringify(p.rec), p.state, p.since, p.lastOk, p.via);
  }

  private async add(rec: NodeRecord, state: PeerState, via: string): Promise<boolean> {
    const cur = this.peers.get(rec.key);
    if (cur) {
      if (rec.ts > cur.rec.ts) cur.rec = rec;
      if (state === 'active' && cur.state !== 'active') {
        cur.state = 'active';
        cur.since = this.now();
      }
      cur.lastOk = this.now();
      cur.fails = 0;
      this.persist(cur);
      return true;
    }
    const id = nodeId(rec.key);
    const bi = bucketIndex(this.selfId, id);
    const same = [...this.peers.values()].filter((p) => bucketIndex(this.selfId, p.id) === bi);
    if (same.length >= this.bucketSize) {
      // k-bucket cheio: o mais antigo só sai se não responder (regra do Kademlia, favorece quem é estável).
      const oldest = same.sort((a, b) => a.lastOk - b.lastOk)[0];
      try {
        await this.backCheck(oldest.rec.addr, oldest.rec.key);
        oldest.lastOk = this.now();
        return false;
      } catch {
        this.remove(oldest.rec.key, 'substituído (não respondeu, k-bucket cheio)');
      }
    }
    const now = this.now();
    const p: Peer = { rec, id, state, since: now, lastOk: now, fails: 0, via };
    this.peers.set(rec.key, p);
    this.persist(p);
    return true;
  }

  private remove(key: string, why: string) {
    const p = this.peers.get(key);
    if (!p) return;
    this.peers.delete(key);
    this.o.db.prepare('DELETE FROM net_peers WHERE key = ?').run(key);
    this.event(label(p.rec), `removido: ${why}`);
  }

  private event(who: string, result: string) {
    this.events.push({ at: this.now(), who, result });
    if (this.events.length > 200) this.events.shift();
    log.info(`rede: ${who} — ${result}`);
  }

  // ---------------------------------------------------------------- checagem de volta

  /** Conecta no endereço e pede para assinar um desafio. Devolve o registro (mais novo) do supernó. */
  async backCheck(addr: string, expectKey?: string): Promise<NodeRecord> {
    const nonce = b64(randomBytes(24));
    const r = await this.o.transport.call(addr, 'net.challenge', { nonce });
    const rec = checkNodeRecord(r?.rec, this.o.allowDirect);
    if (rec.addr !== addr) throw new NetError('o endereço respondeu com outro registro');
    if (expectKey && rec.key !== expectKey) throw new NetError('o endereço respondeu com outra chave');
    let ok = false;
    try {
      ok = verifyEd25519(unb64(rec.key), challengeBytes(nonce, addr), unb64(String(r.sig)));
    } catch {
      ok = false;
    }
    if (!ok) throw new NetError('assinatura do desafio inválida');
    return rec;
  }

  private underLimit(kind: 'join' | 'announce' | 'discover', by: string): string | null {
    const now = this.now();
    const w = this.o.timing.limitWindowMs;
    this.admissions = this.admissions.filter((a) => now - a.at < w);
    const L = this.o.limits;
    if (kind === 'discover') {
      if (this.admissions.filter((a) => a.kind === 'discover').length >= L.discoverPerWindow) return 'limite de descobertas por janela';
    } else {
      if (this.admissions.filter((a) => a.kind !== 'discover').length >= L.joinsPerWindow) return 'limite de entradas por janela';
      if (kind === 'announce' && this.admissions.filter((a) => a.kind === 'announce' && a.by === by).length >= L.perAnnouncerPerWindow) {
        return 'limite de anúncios deste supernó';
      }
    }
    this.admissions.push({ at: now, kind, by });
    return null;
  }

  // ---------------------------------------------------------------- entrada (lado de quem recebe)

  private async onJoin(args: Record<string, unknown>) {
    const rec = checkNodeRecord(args.rec, this.o.allowDirect);
    if (rec.key === this.self.key) throw new NetError('sou eu');
    const who = label(rec);
    const cur = this.peers.get(rec.key);
    if (cur && cur.rec.addr === rec.addr) {
      cur.lastOk = this.now();
      return { status: cur.state };
    }
    const now = this.now();
    const last = Math.max(this.lastAttempt.get(rec.key) ?? 0, this.lastAttempt.get(rec.addr) ?? 0);
    if (now - last < this.o.timing.joinCooldownMs) {
      throw new NetError('pedido repetido; aguarde antes de tentar de novo');
    }
    this.lastAttempt.set(rec.key, now);
    this.lastAttempt.set(rec.addr, now);
    if (this.lastAttempt.size > 5000) this.lastAttempt.clear();

    const limited = this.underLimit('join', rec.key);
    if (limited) {
      this.event(who, `entrada recusada: ${limited}`);
      throw new NetError(limited);
    }
    this.event(who, 'pedido de entrada recebido; fazendo a checagem de volta');
    let fresh: NodeRecord;
    try {
      fresh = await this.backCheck(rec.addr, rec.key);
    } catch (e) {
      this.event(who, `entrada recusada: checagem de volta falhou (${(e as Error).message})`);
      throw new NetError(`checagem de volta falhou: ${(e as Error).message}`);
    }
    if (cur) {
      // Mesmo supernó em endereço novo: troca o endereço, mantém o estado.
      cur.rec = fresh;
      cur.lastOk = this.now();
      this.persist(cur);
      this.event(who, 'endereço atualizado');
      return { status: cur.state };
    }
    await this.add(fresh, 'probation', 'entrada');
    this.event(who, `checagem de volta ok → em quarentena por ${Math.round(this.o.timing.probationMs / 1000)} s`);
    return { status: 'probation', probationMs: this.o.timing.probationMs };
  }

  private async onAnnounce(args: Record<string, unknown>) {
    const rec = checkNodeRecord(args.rec, this.o.allowDirect);
    const from = checkNodeRecord(args.from, this.o.allowDirect);
    if (rec.key === this.self.key) return { status: 'self' };
    const fromPeer = this.peers.get(from.key);
    if (!fromPeer || fromPeer.state !== 'active') throw new NetError('anúncio de quem não é supernó ativo');
    const cur = this.peers.get(rec.key);
    if (cur?.state === 'active') return { status: 'active' };
    if (this.checking.has(rec.key)) return { status: 'checking' };
    const who = label(rec);
    const limited = this.underLimit('announce', from.key);
    if (limited) {
      this.event(who, `anúncio de ${label(from)} recusado: ${limited}`);
      throw new NetError(limited);
    }
    this.checking.add(rec.key);
    try {
      const fresh = await this.backCheck(rec.addr, rec.key);
      await this.add(fresh, 'active', `anunciado por ${from.name}`);
      this.event(who, `aceito (anunciado por ${label(from)}, checagem de volta própria ok)`);
      return { status: 'active' };
    } catch (e) {
      this.event(who, `anúncio de ${label(from)} recusado: checagem de volta falhou (${(e as Error).message})`);
      throw new NetError('checagem de volta falhou');
    } finally {
      this.checking.delete(rec.key);
    }
  }

  /** Supernó citado por um par ativo numa busca: entra direto se passar na checagem de volta. */
  private discover(rec: NodeRecord, via: NodeRecord) {
    if (rec.key === this.self.key || this.peers.has(rec.key) || this.checking.has(rec.key)) return;
    const viaPeer = this.peers.get(via.key);
    if (!viaPeer || viaPeer.state !== 'active') return;
    if (this.underLimit('discover', via.key)) return;
    this.checking.add(rec.key);
    void this.backCheck(rec.addr, rec.key)
      .then(async (fresh) => {
        if (await this.add(fresh, 'active', `descoberto via ${via.name}`)) this.event(label(fresh), `conhecido (via ${label(via)}, checagem de volta ok)`);
      })
      .catch(() => {})
      .finally(() => this.checking.delete(rec.key));
  }

  // ---------------------------------------------------------------- entrada (lado de quem entra)

  async tryJoin() {
    if (this.joinedAt || this.busy.join) return;
    this.busy.join = true;
    try {
      const targets = [...new Set([...this.o.seeds, ...[...this.peers.values()].map((p) => p.rec.addr)])].filter((a) => a !== this.self.addr);
      if (!targets.length) {
        this.joinedAt = this.now();
        this.joinedVia = '';
        log.info('rede: nenhuma semente configurada — este supernó começa uma rede nova');
        return;
      }
      for (const addr of targets) {
        try {
          const seedRec = await withTimeout(this.backCheck(addr), 2 * this.o.timing.rpcTimeoutMs + 10_000);
          // A semente faz a checagem de volta em nós (pelo Tor, pode levar até um prazo inteiro).
          const r = await withTimeout(this.o.transport.call(addr, 'net.join', { rec: this.self }, 2 * this.o.timing.rpcTimeoutMs), 2 * this.o.timing.rpcTimeoutMs + 10_000);
          await this.add(seedRec, 'active', 'semente');
          this.joinedAt = this.now();
          this.joinedVia = seedRec.name;
          log.info(`rede: entrada pedida via ${label(seedRec)} → ${r?.status === 'probation' ? 'em quarentena lá' : r?.status}`);
          await this.lookup(this.selfId);
          return;
        } catch (e) {
          log.warn(`rede: entrada via ${addr.slice(0, 8)}… falhou: ${(e as Error).message} (nova tentativa em ${Math.round(this.o.timing.joinRetryMs / 1000)} s)`);
        }
      }
    } finally {
      this.busy.join = false;
    }
  }

  // ---------------------------------------------------------------- pings e quarentena

  async pingAll() {
    if (this.busy.ping) return;
    this.busy.ping = true;
    try {
      await pool([...this.peers.values()], 8, async (p) => {
        try {
          const rec = await this.backCheck(p.rec.addr, p.rec.key);
          if (rec.ts > p.rec.ts) p.rec = rec;
          p.lastOk = this.now();
          p.fails = 0;
          if (p.state === 'probation' && this.now() - p.since >= this.o.timing.probationMs) {
            p.state = 'active';
            p.since = this.now();
            this.event(label(p.rec), 'passou na quarentena → ativo; anunciando aos outros supernós');
            this.announce(p.rec);
          }
          this.persist(p);
        } catch {
          p.fails++;
          if (p.state === 'probation' && p.fails >= 2) this.remove(p.rec.key, 'não respondeu durante a quarentena');
          else if (this.now() - p.lastOk > this.o.timing.deadAfterMs) this.remove(p.rec.key, 'sem resposta pelo prazo máximo');
        }
      });
    } finally {
      this.busy.ping = false;
    }
  }

  private announce(rec: NodeRecord) {
    for (const p of this.activePeers()) {
      if (p.rec.key === rec.key) continue;
      this.o.transport.call(p.rec.addr, 'net.announce', { rec, from: this.self }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- busca Kademlia

  /** Busca iterativa: os `n` supernós mais próximos de `target` que responderam (pode incluir este). */
  async lookup(target: Buffer, n = this.k): Promise<NodeRecord[]> {
    const cand = new Map<string, NodeRecord>();
    for (const r of this.closest(target, this.bucketSize, false)) cand.set(r.key, r);
    const asked = new Set<string>();
    const answered = new Set<string>();
    const sorted = () => [...cand.values()].sort((a, b) => cmpDist(target, nodeId(a.key), nodeId(b.key)));
    for (let round = 0; round < 12; round++) {
      const batch = sorted()
        .filter((r) => !asked.has(r.key))
        .slice(0, this.alpha);
      if (!batch.length) break;
      await Promise.all(
        batch.map(async (r) => {
          asked.add(r.key);
          try {
            const res = await this.o.transport.call(r.addr, 'net.find_node', { target: target.toString('hex') });
            answered.add(r.key);
            for (const raw of Array.isArray(res?.nodes) ? res.nodes.slice(0, 20) : []) {
              try {
                const nr = checkNodeRecord(raw, this.o.allowDirect);
                if (nr.key === this.self.key) continue;
                if (!cand.has(nr.key)) cand.set(nr.key, nr);
                this.discover(nr, r);
              } catch {
                /* ignora registro inválido */
              }
            }
          } catch {
            /* sem resposta */
          }
        }),
      );
      if (sorted()
        .slice(0, n)
        .every((r) => asked.has(r.key))) break;
    }
    const out = [...sorted().filter((r) => answered.has(r.key)), this.self];
    return out.sort((a, b) => cmpDist(target, nodeId(a.key), nodeId(b.key))).slice(0, n);
  }

  /** Grava registros nos K supernós responsáveis (busca a chave uma vez por grupo). */
  async publish(recs: Rec[]): Promise<{ stored: number; nodes: string[] }> {
    const groups = new Map<string, { dkey: Buffer; recs: Rec[] }>();
    for (const r of recs) {
      const info = checkRec(r, this.now());
      const hex = info.dkey.toString('hex');
      const g = groups.get(hex) ?? { dkey: info.dkey, recs: [] };
      g.recs.push(r);
      groups.set(hex, g);
    }
    let stored = 0;
    const names = new Set<string>();
    for (const g of groups.values()) {
      const targets = await this.lookup(g.dkey);
      for (const t of targets) {
        if (t.key === this.self.key) {
          for (const r of g.recs) if ((await this.putChecked(checkRec(r, this.now()))).stored) stored++;
          names.add(t.name);
          continue;
        }
        try {
          for (let i = 0; i < g.recs.length; i += 50) {
            const res = await this.o.transport.call(t.addr, 'rec.putMany', { recs: g.recs.slice(i, i + 50) });
            stored += (res?.results ?? []).filter((x: { stored: boolean }) => x.stored).length;
          }
          names.add(t.name);
        } catch (e) {
          log.warn(`rede: falhou gravar em ${label(t)}: ${(e as Error).message}`);
        }
      }
    }
    return { stored, nodes: [...names] };
  }

  // ---------------------------------------------------------------- replicação (anti-entropia)

  private async syncTick() {
    if (this.joinedAt) {
      // Refresh do Kademlia: o próprio ID (vizinhos) + um ID aleatório (descobre quem está longe no espaço,
      // ex.: quem entrou enquanto este estava em quarentena e nunca foi anunciado a ele).
      await this.lookup(this.selfId).catch(() => []);
      await this.lookup(randomBytes(32)).catch(() => []);
    }
    await this.replicate();
  }

  async replicate(): Promise<{ pushed: number }> {
    if (this.busy.sync) return { pushed: 0 };
    this.busy.sync = true;
    let pushed = 0;
    try {
      const now = this.now();
      const groups = this.o.store.groups();
      const plan = new Map<string, { rec: NodeRecord; items: SyncItem[]; dkeys: Set<string> }>();
      const leaving: { dkey: string; resp: NodeRecord[] }[] = [];
      for (const [dkey, items] of groups) {
        const resp = this.closest(Buffer.from(dkey, 'hex'), this.k, true);
        const mine = resp.some((r) => r.key === this.self.key);
        this.o.store.setUnresponsible(dkey, mine ? null : now);
        if (!mine) leaving.push({ dkey, resp });
        for (const r of resp) {
          // Quem está falhando nos pings não recebe (ainda conta como responsável até ser removido).
          if (r.key === this.self.key || (this.peers.get(r.key)?.fails ?? 0) > 0) continue;
          const p = plan.get(r.key) ?? { rec: r, items: [], dkeys: new Set<string>() };
          p.items.push(...items);
          p.dkeys.add(dkey);
          plan.set(r.key, p);
        }
      }
      const confirmed = new Map<string, number>();
      await pool([...plan.values()], 4, async (p) => {
        try {
          let sent = 0;
          for (let i = 0; i < p.items.length; i += MAX_SYNC_ITEMS) {
            const chunk = p.items.slice(i, i + MAX_SYNC_ITEMS);
            const res = await this.o.transport.call(p.rec.addr, 'sync.offer', { items: chunk });
            const want = new Set<string>(Array.isArray(res?.want) ? res.want.map(String) : []);
            const recs = chunk
              .filter((it) => want.has(it.id))
              .map((it) => this.o.store.raw(it.id))
              .filter((x): x is string => !!x);
            let batch: unknown[] = [];
            let size = 0;
            const flush = async () => {
              if (!batch.length) return;
              await this.o.transport.call(p.rec.addr, 'rec.putMany', { recs: batch });
              sent += batch.length;
              batch = [];
              size = 0;
            };
            for (const text of recs) {
              if (size + text.length > MAX_PUSH_CHARS || batch.length >= 50) await flush();
              batch.push(JSON.parse(text));
              size += text.length;
            }
            await flush();
          }
          for (const d of p.dkeys) confirmed.set(d, (confirmed.get(d) ?? 0) + 1);
          if (sent) log.info(`rede: replicação → ${sent} registro(s) enviados a ${label(p.rec)}`);
          pushed += sent;
        } catch (e) {
          log.warn(`rede: replicação com ${label(p.rec)} falhou: ${(e as Error).message}`);
        }
      });
      // Chaves pelas quais este supernó não responde mais: apaga depois do prazo, se todos os responsáveis confirmaram.
      for (const { dkey, resp } of leaving) {
        const since = this.o.store.unresponsibleSince(dkey);
        if (since !== null && now - since >= this.o.timing.graceMs && (confirmed.get(dkey) ?? 0) >= resp.length) {
          const n = this.o.store.dropKey(dkey);
          log.info(`rede: ${n} registro(s) entregues aos responsáveis e apagados daqui (chave ${dkey.slice(0, 8)}…)`);
        }
      }
    } finally {
      this.busy.sync = false;
    }
    return { pushed };
  }

  // ---------------------------------------------------------------- perfis e nomes (como o app vai ler)

  private ask(n: NodeRecord, op: string, args: Record<string, unknown>): Promise<any> {
    return n.key === this.self.key ? this.handle(op, args) : this.o.transport.call(n.addr, op, args);
  }

  /** Busca por nome: pergunta aos K responsáveis por "name:<nome>", junta por autor e confere tudo. */
  async searchName(input: string): Promise<{ name: string; tag: string; author: string; ts: number }[]> {
    const name = normalizeName(input);
    if (!isValidName(name)) throw new NetError('nome inválido');
    const targets = await this.lookup(dhtKey(`name:${name}`));
    const best = new Map<string, Rec>();
    await Promise.all(
      targets.map(async (n) => {
        try {
          const r = await this.ask(n, 'name.search', { name });
          for (const raw of Array.isArray(r?.entries) ? r.entries : []) {
            try {
              const info = checkRec(raw, this.now());
              if (info.rec.type !== 'name' || info.rec.body.name !== name || !info.tagProof) continue;
              if (!(await this.tags.check(info.rec.author, info.tagProof.name, info.tagProof.nonce, info.tagProof.tag))) continue;
              const cur = best.get(info.rec.author);
              if (!cur || cur.ts < info.rec.ts) best.set(info.rec.author, info.rec);
            } catch {
              /* registro inválido: ignora */
            }
          }
        } catch {
          /* responsável fora do ar */
        }
      }),
    );
    return [...best.values()]
      .filter((r) => r.body.active === true)
      .map((r) => ({ name, tag: String(r.body.tag), author: r.author, ts: r.ts }));
  }

  /** Perfil mais novo e válido entre os K responsáveis. */
  async profile(author: string): Promise<{ rec: Rec; from: string[]; stale: string[] } | null> {
    const targets = await this.lookup(dhtKey(`profile:${author}`));
    const got: { n: NodeRecord; rec: Rec }[] = [];
    await Promise.all(
      targets.map(async (n) => {
        try {
          const r = await this.ask(n, 'rec.get', { type: 'profile', author });
          if (!r?.rec) return;
          const info = checkRec(r.rec, this.now());
          if (info.rec.type !== 'profile' || info.rec.author !== author || !info.tagProof) return;
          if (await this.tags.check(author, info.tagProof.name, info.tagProof.nonce, info.tagProof.tag)) got.push({ n, rec: info.rec });
        } catch {
          /* ignora */
        }
      }),
    );
    if (!got.length) return null;
    const best = got.reduce((a, b) => (b.rec.ts > a.rec.ts ? b : a)).rec;
    return { rec: best, from: got.filter((g) => g.rec.ts === best.ts).map((g) => g.n.name), stale: got.filter((g) => g.rec.ts < best.ts).map((g) => g.n.name) };
  }

  // ---------------------------------------------------------------- leitura de um log (como o app vai ler)

  /**
   * Lê o log de um autor pela rede e confere a corrente:
   *  1) pede a CABEÇA aos K responsáveis e fica com a de maior seq (cabeça antiga = supernó atrasado);
   *  2) baixa as entradas por número (lotes), começando por quem tem a cabeça mais nova; falta num → pede a outro;
   *  3) anda de trás para frente: hash(#N) tem que ser o hash da cabeça; hash(#N-1) tem que ser o prev de #N; …
   *     até #1, cujo prev é "". Post apagado vem só como marca {seq, hash, prev}: o hash dele é atestado pelo
   *     prev ASSINADO da entrada seguinte, e o prev dele é conferido pela entrada anterior — mentir quebra a corrente.
   */
  async readLog(author: string): Promise<LogRead> {
    const targets = await this.lookup(dhtKey(logLabel(author)));
    const ask = (n: NodeRecord, op: string, args: Record<string, unknown>): Promise<any> =>
      n.key === this.self.key ? this.handle(op, args) : this.o.transport.call(n.addr, op, args);

    return readLogFrom(targets, ask, author, this.now());
  }

  // ---------------------------------------------------------------- admin

  peerList() {
    const now = this.now();
    return [...this.peers.values()]
      .sort((a, b) => cmpDist(this.selfId, a.id, b.id))
      .map((p) => ({
        name: p.rec.name,
        addr: p.rec.addr,
        key: p.rec.key,
        state: p.state === 'probation' ? 'quarentena' : p.fails > 0 ? 'falhando' : 'ativo',
        since: p.since,
        lastOkAgoS: Math.round((now - p.lastOk) / 1000),
        fails: p.fails,
        via: p.via,
        bucket: bucketIndex(this.selfId, p.id),
      }));
  }

  joinEvents() {
    return [...this.events];
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new NetError('tempo esgotado')), ms)))]).finally(() => clearTimeout(t));
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}


/** Lê e confere o log de um autor a partir dos K responsáveis (usado pelo supernó e pelo observador). */
export async function readLogFrom(
  targets: NodeRecord[],
  ask: (n: NodeRecord, op: string, args: Record<string, unknown>) => Promise<any>,
  author: string,
  now: number,
): Promise<LogRead> {
  const heads = await Promise.all(
    targets.map(async (n) => {
      try {
        const r = await ask(n, 'rec.get', { type: 'head', author });
        if (!r?.rec) return { n, seq: null as number | null, hash: '', note: 'não tem a cabeça' };
        const info = checkRec(r.rec, now);
        if (info.rec.type !== 'head' || info.rec.author !== author) return { n, seq: null as number | null, hash: '', note: 'cabeça inválida' };
        return { n, seq: Number(info.rec.body.seq) as number | null, hash: String(info.rec.body.hash), note: '' };
      } catch (e) {
        return { n, seq: null as number | null, hash: '', note: `sem resposta (${(e as Error).message})` };
      }
    }),
  );
  const valid = heads.filter((h) => h.seq !== null).sort((a, b) => b.seq! - a.seq!);
  const nodes = heads.map((h) => ({
    name: h.n.name,
    head: h.seq,
    note: h.note || (valid.length && h.seq !== null && h.seq < valid[0].seq! ? 'atrasado' : ''),
  }));
  if (!valid.length) return { nodes, head: null, entries: [], verified: false, notes: ['nenhum responsável tem a cabeça deste autor'] };
  const best = { ...valid[0], seq: valid[0].seq! };
  const notes: string[] = [];
  if (valid.some((h) => h.seq === best.seq && h.hash !== best.hash)) notes.push('cabeças diferentes com o mesmo número: o autor assinou duas versões');

  type Got = { hash: string; prev: string; deleted: boolean; rec?: Rec; from: string };
  const got = new Map<number, Got>();
  const order = [...valid.map((h) => h.n), ...heads.filter((h) => h.seq === null).map((h) => h.n)];
  for (const n of order) {
    for (let from = 1; from <= best.seq; from += 200) {
      let missing = false;
      for (let s = from; s < from + 200 && s <= best.seq; s++) if (!got.has(s)) missing = true;
      if (!missing) continue;
      try {
        const r = await ask(n, 'log.get', { author, from, limit: 200 });
        for (const x of Array.isArray(r?.entries) ? r.entries : []) {
          if (x?.deleted) {
            const seq = Number(x.seq);
            if (Number.isSafeInteger(seq) && !got.has(seq)) got.set(seq, { hash: String(x.hash), prev: String(x.prev ?? ''), deleted: true, from: n.name });
            continue;
          }
          try {
            const info = checkRec(x, now);
            const seq = Number(info.rec.body.seq);
            if (info.rec.type === 'entry' && info.rec.author === author && !got.has(seq)) {
              got.set(seq, { hash: info.hash, prev: String(info.rec.body.prev), deleted: false, rec: info.rec, from: n.name });
            }
          } catch {
            /* entrada inválida: ignora (outro supernó pode ter a certa) */
          }
        }
      } catch {
        break;
      }
    }
  }

  const entries: LogRead['entries'] = [];
  let expect: string | null = best.hash;
  let verified = true;
  for (let s = best.seq; s >= 1; s--) {
    const g = got.get(s);
    if (!g) {
      entries.push({ seq: s, status: 'faltando' });
      expect = null;
      verified = false;
      continue;
    }
    const link = expect === null ? 'sem-elo' : g.hash === expect ? 'ok' : 'quebrado';
    if (link !== 'ok') verified = false;
    entries.push({
      seq: s,
      status: link === 'ok' ? (g.deleted ? 'apagado' : 'ok') : link,
      hash: g.hash,
      prev: g.prev,
      from: g.from,
      kind: g.rec ? String(g.rec.body.kind) : undefined,
      text: g.rec?.body.kind === 'post' || g.rec?.body.kind === 'reply' ? String(g.rec.body.text) : undefined,
      // delete: entrada apagada; reply/like: post alvo da interação
      target: g.rec?.body.kind === 'delete' ? String(g.rec.body.target) : g.rec?.body.to ? String(g.rec.body.to) : undefined,
      ts: g.rec?.ts,
    });
    expect = g.prev;
  }
  if (expect !== '' && expect !== null) {
    verified = false;
    notes.push('a entrada #1 deveria ter prev vazio');
  }
  return { nodes, head: { seq: best.seq, hash: best.hash, from: valid.filter((h) => h.seq === best.seq).map((h) => h.n.name) }, entries, verified, notes };
}