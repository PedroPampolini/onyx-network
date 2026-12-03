import { connect, type Socket } from 'node:net';
import { WebSocket } from 'ws';

import { isDirectAddr, isOnionAddr, NetError } from './nodeRecord.ts';

/**
 * Conexões de SAÍDA do supernó para outros supernós: sessão anônima (frame {t:"anon"}) + RPC.
 * - Tor: SOCKS5 do tor.exe do próprio supernó → ws://<addr>.onion/
 * - direto: ws://127.0.0.1:porta/ (testes automáticos e cluster --direto)
 * Uma conexão por endereço, reaproveitada e fechada depois de 60 s parada.
 */
export class RemoteError extends Error {}

export type Transport = {
  call(addr: string, op: string, args: object, timeoutMs?: number): Promise<any>;
  open(): string[];
  close(): void;
};

const MAX_FRAME = 512 * 1024;
const IDLE_MS = 60_000;

export function makeTransport(opts: { mode: 'tor' | 'direct'; socksPort?: number; timeoutMs: number }): Transport {
  const pool = new Map<string, Promise<Client>>();

  const get = (addr: string): Promise<Client> => {
    let p = pool.get(addr);
    if (!p) {
      p = Client.open(addr, opts).then(
        (c) => {
          c.onClose = () => pool.delete(addr);
          return c;
        },
        (e) => {
          pool.delete(addr);
          throw e;
        },
      );
      pool.set(addr, p);
    }
    return p;
  };

  return {
    async call(addr, op, args, timeoutMs = opts.timeoutMs) {
      const c = await get(addr);
      return c.call(op, args, timeoutMs);
    },
    open: () => [...pool.keys()],
    close() {
      for (const p of pool.values()) p.then((c) => c.close(), () => {});
      pool.clear();
    },
  };
}

class Client {
  private n = 0;
  private pending = new Map<string, { res: (v: any) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private idle: NodeJS.Timeout | null = null;
  onClose: () => void = () => {};

  private constructor(private readonly ws: WebSocket) {
    ws.on('message', (d) => {
      let f: Record<string, unknown>;
      try {
        f = JSON.parse(d.toString());
      } catch {
        return;
      }
      if (f.t !== 'rpc-r') return;
      const p = this.pending.get(String(f.rid));
      if (!p) return;
      this.pending.delete(String(f.rid));
      clearTimeout(p.timer);
      if (f.ok) p.res(f.result);
      else p.rej(new RemoteError(String(f.error ?? 'erro')));
      this.touch();
    });
    const fail = () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.rej(new NetError('conexão encerrada'));
      }
      this.pending.clear();
      if (this.idle) clearTimeout(this.idle);
      this.onClose();
    };
    ws.on('close', fail);
    ws.on('error', () => {});
    this.touch();
  }

  static async open(addr: string, opts: { mode: 'tor' | 'direct'; socksPort?: number; timeoutMs: number }): Promise<Client> {
    let url: string;
    let socket: Socket | undefined;
    if (isOnionAddr(addr)) {
      if (opts.mode !== 'tor' || !opts.socksPort) throw new NetError('sem Tor para alcançar .onion');
      socket = await socks5(opts.socksPort, `${addr}.onion`, 80, opts.timeoutMs);
      url = `ws://${addr}.onion/`;
    } else if (isDirectAddr(addr)) {
      if (opts.mode !== 'direct') throw new NetError('endereço direto não permitido');
      url = `ws://${addr}/`;
    } else {
      throw new NetError('endereço inválido');
    }
    const ws = new WebSocket(url, { maxPayload: MAX_FRAME, handshakeTimeout: opts.timeoutMs, ...(socket ? { createConnection: () => socket } : {}) });
    // Pelo Tor, a conexão pode morrer sem "error" (circuito caiu): prazo absoluto + "close" também encerram.
    await new Promise<void>((res, rej) => {
      const fail = (e: Error) => {
        clearTimeout(timer);
        ws.terminate();
        socket?.destroy();
        rej(e);
      };
      const timer = setTimeout(() => fail(new NetError('tempo esgotado ao conectar')), opts.timeoutMs + 5000);
      ws.once('open', () => {
        clearTimeout(timer);
        res();
      });
      ws.once('error', (e) => fail(new NetError(`sem conexão: ${e.message}`)));
      ws.once('close', () => fail(new NetError('conexão encerrada ao conectar')));
      ws.once('unexpected-response', () => fail(new NetError('resposta inesperada')));
    });
    ws.send(JSON.stringify({ t: 'anon' }));
    return new Client(ws);
  }

  call(op: string, args: object, timeoutMs: number): Promise<any> {
    if (this.ws.readyState !== this.ws.OPEN) return Promise.reject(new NetError('conexão encerrada'));
    const rid = String(++this.n);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        rej(new NetError('tempo esgotado'));
        // Pelo Tor, prazo estourado costuma ser circuito morto que não fecha sozinho: derruba a conexão para
        // a próxima chamada abrir uma nova (senão todas as seguintes reusariam o socket morto).
        this.ws.terminate();
      }, timeoutMs);
      this.pending.set(rid, { res, rej, timer });
      this.ws.send(JSON.stringify({ t: 'rpc', rid, op, args }));
      this.touch();
    });
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.pending.size === 0) this.close();
      else this.touch();
    }, IDLE_MS);
    this.idle.unref();
  }

  close() {
    this.ws.close();
  }
}

/** SOCKS5 mínimo (sem autenticação), suficiente para o SocksPort do Tor. */
function socks5(port: number, host: string, dstPort: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let stage = 0;
    const timer = setTimeout(() => done(new NetError('tempo esgotado no Tor')), timeoutMs);
    const done = (err?: Error) => {
      clearTimeout(timer);
      s.removeAllListeners('data');
      if (err) {
        s.destroy();
        reject(err);
      } else resolve(s);
    };
    s.once('error', (e) => done(new NetError(`SOCKS: ${e.message}`)));
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return done(new NetError('SOCKS recusou'));
        buf = buf.subarray(2);
        stage = 1;
        const h = Buffer.from(host, 'ascii');
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([dstPort >> 8, dstPort & 0xff])]));
      }
      if (stage === 1) {
        if (buf.length < 5) return;
        if (buf[1] !== 0) return done(new NetError(`Tor não alcançou o supernó (código SOCKS ${buf[1]})`));
        const len = buf[3] === 1 ? 10 : buf[3] === 4 ? 22 : 7 + buf[4];
        if (buf.length < len) return;
        if (buf.length > len) s.unshift(buf.subarray(len));
        done();
      }
    });
  });
}
