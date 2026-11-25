import { WebSocketServer, type WebSocket } from 'ws';

import { decodeVerifiedCard, type IdentityCard } from './protocol/card.ts';
import { b64, randomBytes, signEd25519, unb64 } from './protocol/crypto.ts';
import { initTranscript, NONCE_BYTES, respTranscript, verifyDeviceSig } from './protocol/handshake.ts';
import { log } from './log.ts';
import { RegistryError, type Registry } from './registry/registry.ts';

/**
 * Servidor WebSocket atrás do .onion (escuta só em 127.0.0.1).
 *
 * 1) Handshake de identidade igual ao dos celulares (o supernó é sempre o lado R).
 * 2) Depois de autenticado, RPC:
 *      {"t":"rpc","rid":"<id>","op":"uname.check"|"uname.register"|"uname.lookup"|"uname.mine"|"log.sth"|"log.consistency","args":{...}}
 *      {"t":"rpc-r","rid":"<id>","ok":true,"result":{...}}  |  {"t":"rpc-r","rid":"<id>","ok":false,"error":"..."}
 *    O supernó só sabe QUEM pediu (raiz autenticada) — não participa de E2EE.
 */
const MAX_FRAME = 64 * 1024;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const RPC_PER_MINUTE = 30;

export type ServerDeps = {
  port: number;
  registry: Registry;
  myCard: () => IdentityCard;
  myCardEncoded: () => string;
  deviceSeed: Uint8Array;
};

export function startServer(deps: ServerDeps): Promise<WebSocketServer> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: deps.port, maxPayload: MAX_FRAME });
  wss.on('connection', (ws) => new Connection(ws, deps));
  return new Promise((res, rej) => {
    wss.once('listening', () => res(wss));
    wss.once('error', rej);
  });
}

class Connection {
  private peer: IdentityCard | null = null;
  private hello: { card: IdentityCard; nI: string; nR: string } | null = null;
  private rpcTimes: number[] = [];

  constructor(
    private readonly ws: WebSocket,
    private readonly deps: ServerDeps,
  ) {
    const timer = setTimeout(() => {
      if (!this.peer) ws.close(4001, 'handshake expirou');
    }, HANDSHAKE_TIMEOUT_MS);
    ws.on('close', () => clearTimeout(timer));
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
    switch (j.t) {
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
        this.deps.registry.rememberCard(card);
        log.info(`conectado: ${card.root.slice(0, 8)}…`);
        return;
      }
      default:
        throw new Error('frame antes da autenticação');
    }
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
    const reg = this.deps.registry;
    const peer = this.peer!;
    try {
      switch (j.op) {
        case 'uname.check':
          return reply({ ok: true, result: reg.check(String(args.username ?? '')) });
        case 'uname.register': {
          const result = reg.register(String(args.username ?? ''), peer.root);
          log.info(`registrado @${reg.byRoot(peer.root)?.u} (${peer.root.slice(0, 8)}…)`);
          return reply({ ok: true, result });
        }
        case 'uname.lookup': {
          const result = reg.lookup(String(args.username ?? ''));
          return reply({ ok: true, result: result ?? { found: false } });
        }
        case 'uname.mine': {
          const cert = reg.certByRoot(peer.root);
          return reply({ ok: true, result: { cert } });
        }
        case 'log.sth':
          return reply({ ok: true, result: reg.treeHead() });
        case 'log.consistency':
          return reply({ ok: true, result: reg.consistency(Number(args.first), Number(args.second ?? reg.size)) });
        default:
          return reply({ ok: false, error: 'operação desconhecida' });
      }
    } catch (e) {
      const msg = e instanceof RegistryError ? e.message : 'erro interno';
      if (!(e instanceof RegistryError)) log.error(`rpc ${String(j.op)}: ${(e as Error).stack}`);
      return reply({ ok: false, error: msg });
    }
  }
}
