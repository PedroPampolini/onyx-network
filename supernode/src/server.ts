import { createServer } from 'node:http';

import { WebSocketServer, type WebSocket } from 'ws';

import { decodeVerifiedCard, type IdentityCard } from './protocol/card.ts';
import { b64, randomBytes, signEd25519, unb64 } from './protocol/crypto.ts';
import { initTranscript, NONCE_BYTES, respTranscript, verifyDeviceSig } from './protocol/handshake.ts';
import { log } from './log.ts';
import { BackupError, type Backups } from './backup/backup.ts';
import { MailboxError, type Mailbox } from './mailbox/mailbox.ts';
import type { Cards } from './cards.ts';
import { NetError, type NetworkLike } from './net/api.ts';
import { RecError } from './net/records.ts';
import { TagError } from './net/tag.ts';

/**
 * Servidor WebSocket atrás do .onion (escuta só em 127.0.0.1).
 *
 * 1) Handshake de identidade igual ao dos celulares (o supernó é sempre o lado R).
 * 2) Depois de autenticado, RPC:
 *      {"t":"rpc","rid":"<id>","op":"<operação>","args":{...}}
 *      mailbox:  mbox.put {to,id,env} | mbox.fetch {limit} | mbox.ack {ids} | keys.put {bundles,fallback} | keys.get {root} | keys.count
 *      contatos: card.get {root} (último cartão conhecido) | backup.put {blob,ts} | backup.get (só o próprio)
 *    A mailbox é da REDE (ADR 0023): o app deposita e busca nos K supernós mais próximos de H("mbox:"+raiz), e
 *    qualquer supernó atende. card.get e backup.* ficam só para APKs antigos (hoje: registros "card" e "backup").
 *      {"t":"rpc-r","rid":"<id>","ok":true,"result":{...}}  |  {"t":"rpc-r","rid":"<id>","ok":false,"error":"..."}
 *    O supernó só sabe QUEM pediu (raiz autenticada) — não participa de E2EE.
 *
 * 3) Sessão ANÔNIMA (Fase 5, ADR 0020): primeiro frame {"t":"anon"}, sem identidade. Usada pelos outros
 *    supernós e (depois) pelos apps para ler/gravar registros assinados. Ninguém é identificado.
 */
// keys.put leva até 25 pacotes de ~2,5 KB; mbox.put até 64 KB de envelope.
const MAX_FRAME = 512 * 1024;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const RPC_PER_MINUTE = 60;
// Sessões anônimas são usadas na replicação entre supernós (lotes): limite maior.
const ANON_RPC_PER_MINUTE = 1200;
const ANON_IDLE_MS = 5 * 60_000;

/** O que o admin pode ver das conexões abertas (o mesmo que qualquer operador veria). */
export class ConnStats {
  /** Apps autenticados (mailbox, backup): raiz de cada conexão. */
  readonly apps = new Map<object, string>();
  anon = 0;
  anonTotal = 0;
}

export type ServerDeps = {
  port: number;
  cards: Cards;
  mailbox: Mailbox;
  backups: Backups;
  myCard: () => IdentityCard;
  myCardEncoded: () => string;
  deviceSeed: Uint8Array;
  net?: () => NetworkLike | null;
  stats?: ConnStats;
  /** Resumo público para GET /health (nada sobre usuários). */
  health?: () => Record<string, unknown>;
};

/**
 * HTTP simples na mesma porta do WebSocket (o .onion aponta para ela):
 *   GET /        página curta "Onyx supernó: ativo" (abrir no Tor Browser);
 *   GET /health  JSON para healthcheck (Docker, monitoramento). Só dados do próprio supernó, nunca de usuários.
 * Qualquer outra coisa: 404. O upgrade para WebSocket continua igual.
 */
export function startServer(deps: ServerDeps): Promise<WebSocketServer> {
  const http = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const head = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...head, allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/health') {
      const body = JSON.stringify({ ok: true, service: 'onyx-supernode', ...(deps.health?.() ?? {}) });
      res.writeHead(200, { ...head, 'content-type': 'application/json; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (path === '/') {
      const name = String(deps.health?.().name ?? 'Onyx supernó').replace(/[<>&"]/g, '');
      const body = `<!doctype html><meta charset="utf-8"><title>Onyx supernó</title><p>Onyx supernó: <b>ativo</b> (${name}).</p><p>Este endereço é um ponto da rede Onyx. Ele fala com o app, não com navegadores. Estado: <a href="/health">/health</a>.</p>`;
      res.writeHead(200, { ...head, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(404, { ...head, 'content-type': 'text/plain; charset=utf-8' }).end('não encontrado');
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_FRAME });
  wss.on('connection', (ws) => new Connection(ws, deps));
  wss.on('close', () => http.close());
  return new Promise((res, rej) => {
    http.once('error', rej);
    http.listen(deps.port, '127.0.0.1', () => res(wss));
  });
}

class Connection {
  private peer: IdentityCard | null = null;
  private anon = false;
  private idle: NodeJS.Timeout | null = null;
  private hello: { card: IdentityCard; nI: string; nR: string } | null = null;
  private rpcTimes: number[] = [];

  constructor(
    private readonly ws: WebSocket,
    private readonly deps: ServerDeps,
  ) {
    const timer = setTimeout(() => {
      if (!this.peer && !this.anon) ws.close(4001, 'handshake expirou');
    }, HANDSHAKE_TIMEOUT_MS);
    ws.on('close', () => {
      clearTimeout(timer);
      if (this.idle) clearTimeout(this.idle);
      deps.stats?.apps.delete(this);
      if (this.anon && deps.stats) deps.stats.anon--;
    });
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return ws.close(1003, 'só texto');
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return ws.close(1003, 'json inválido');
      }
      try {
        this.onFrame(json);
      } catch (e) {
        log.warn(`conexão rejeitada: ${(e as Error).message}`);
        ws.close(4003, 'protocolo inválido');
      }
    });
    ws.on('error', () => {});
  }

  private send(obj: unknown) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private onFrame(j: Record<string, unknown>) {
    if (this.peer) return this.onAuthed(j);
    if (this.anon) return this.onAnon(j);
    switch (j.t) {
      case 'anon': {
        if (this.hello) throw new Error('anon depois de hello');
        if (!this.deps.net?.()) throw new Error('rede indisponível');
        this.anon = true;
        if (this.deps.stats) {
          this.deps.stats.anon++;
          this.deps.stats.anonTotal++;
        }
        this.touch();
        return;
      }
      case 'hello': {
        if (this.hello) throw new Error('hello repetido');
        const card = decodeVerifiedCard(String(j.card));
        const nI = String(j.nonce);
        if (unb64(nI).length !== NONCE_BYTES) throw new Error('nonce inválido');
        const me = this.deps.myCard();
        const nR = b64(randomBytes(NONCE_BYTES));
        const sig = b64(signEd25519(this.deps.deviceSeed, respTranscript(nI, nR, me.onion, card.onion)));
        this.hello = { card, nI, nR };
        return this.send({ t: 'welcome', card: this.deps.myCardEncoded(), nonce: nR, sig });
      }
      case 'auth': {
        if (!this.hello) throw new Error('auth antes de hello');
        const { card, nI, nR } = this.hello;
        const me = this.deps.myCard();
        if (!verifyDeviceSig(card, initTranscript(nI, nR, me.onion, card.onion), String(j.sig))) {
          throw new Error('prova de identidade inválida');
        }
        this.peer = card;
        this.deps.stats?.apps.set(this, card.root);
        this.deps.cards.remember(card);
        log.info(`conectado: ${card.root.slice(0, 8)}…`);
        return;
      }
      default:
        throw new Error('frame antes da autenticação');
    }
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.ws.close(1000, 'inativa'), ANON_IDLE_MS);
  }

  private onAnon(j: Record<string, unknown>) {
    if (j.t !== 'rpc') return;
    this.touch();
    const rid = String(j.rid ?? '').slice(0, 64);
    const reply = (body: object) => this.send({ t: 'rpc-r', rid, ...body });
    const now = Date.now();
    this.rpcTimes = this.rpcTimes.filter((t) => now - t < 60_000);
    if (this.rpcTimes.length >= ANON_RPC_PER_MINUTE) return reply({ ok: false, error: 'muitas requisições; tente em instantes' });
    this.rpcTimes.push(now);
    const net = this.deps.net?.();
    if (!net) return reply({ ok: false, error: 'rede indisponível' });
    const op = String(j.op ?? '');
    Promise.resolve()
      .then(() => net.handle(op, (j.args ?? {}) as Record<string, unknown>))
      .then(
        (result) => reply({ ok: true, result }),
        (e) => {
          const known = e instanceof NetError || e instanceof RecError || e instanceof TagError;
          if (!known) log.error(`rpc anônima ${op}: ${(e as Error).stack}`);
          reply({ ok: false, error: known ? (e as Error).message : 'erro interno' });
        },
      );
  }

  private onAuthed(j: Record<string, unknown>) {
    if (j.t !== 'rpc') return; // ignora o resto (ex.: bundle-req: o supernó não conversa por E2EE)
    const rid = String(j.rid ?? '').slice(0, 64);
    const reply = (body: object) => this.send({ t: 'rpc-r', rid, ...body });

    const now = Date.now();
    this.rpcTimes = this.rpcTimes.filter((t) => now - t < 60_000);
    if (this.rpcTimes.length >= RPC_PER_MINUTE) return reply({ ok: false, error: 'muitas requisições; tente em instantes' });
    this.rpcTimes.push(now);

    const args = (j.args ?? {}) as Record<string, unknown>;
    const peer = this.peer!;
    try {
      switch (j.op) {
        case 'mbox.put':
          return reply({ ok: true, result: this.deps.mailbox.put(peer.root, String(args.to ?? ''), String(args.id ?? ''), String(args.env ?? '')) });
        case 'mbox.fetch':
          return reply({ ok: true, result: { envelopes: this.deps.mailbox.fetch(peer.root, Number(args.limit ?? 50)) } });
        case 'mbox.ack':
          return reply({ ok: true, result: this.deps.mailbox.ack(peer.root, Array.isArray(args.ids) ? args.ids.map(String) : []) });
        case 'keys.put':
          return reply({
            ok: true,
            result: this.deps.mailbox.putKeys(
              peer.root,
              Array.isArray(args.bundles) ? (args.bundles as { kid: number; bundle: string }[]) : [],
              typeof args.fallback === 'string' ? args.fallback : null,
            ),
          });
        case 'keys.get':
          return reply({ ok: true, result: this.deps.mailbox.takeKeys(String(args.root ?? '')) });
        case 'keys.count':
          return reply({ ok: true, result: { count: this.deps.mailbox.keyCount(peer.root), pending: this.deps.mailbox.pendingCount(peer.root) } });
        case 'card.get':
          return reply({ ok: true, result: { card: this.deps.cards.byRoot(String(args.root ?? '')) } });
        case 'backup.put':
          return reply({ ok: true, result: this.deps.backups.put(peer.root, String(args.blob ?? ''), Number(args.ts)) });
        case 'backup.get':
          return reply({ ok: true, result: this.deps.backups.get(peer.root) });
        default:
          return reply({ ok: false, error: 'operação desconhecida' });
      }
    } catch (e) {
      const known = e instanceof MailboxError || e instanceof BackupError;
      const msg = known ? (e as Error).message : 'erro interno';
      if (!known) log.error(`rpc ${String(j.op)}: ${(e as Error).stack}`);
      return reply({ ok: false, error: msg });
    }
  }
}
