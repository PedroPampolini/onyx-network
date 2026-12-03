import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

import { log } from './log.ts';
import { b64, publicKey, randomBytes, unb64 } from './protocol/crypto.ts';
import { signNodeRecord } from './net/nodeRecord.ts';
import type { LogRead, Network } from './net/network.ts';
import { dhtKey, recHash, signRec, type Rec } from './net/records.ts';
import { isValidName, mineTag, normalizeName } from './net/tag.ts';
import type { RecordStore } from './net/store.ts';
import type { ConnStats } from './server.ts';
import { isHex32 } from './net/xor.ts';

/**
 * Admin do supernó: HTTP só em 127.0.0.1, protegido por token (DATA_DIR/admin.json).
 * NUNCA fica exposto pelo .onion. Mostra só o que qualquer operador de supernó consegue ver,
 * então também serve para auditar que nada sensível fica guardado aqui.
 *
 *   GET  /status            resumo (JSON)
 *   GET  /peers             tabela de rotas (JSON)
 *   POST /cmd {line}        comando de texto → {text}
 */
export type AdminCtx = {
  dataDir: string;
  port: number;
  net: Network;
  store: RecordStore;
  stats: ConnStats;
  startedAt: number;
  transportMode: 'tor' | 'direct';
  /** Endereços com conexão de saída aberta (outros supernós). */
  outbound: () => string[];
};

export async function startAdmin(ctx: AdminCtx): Promise<Server | null> {
  if (ctx.port < 0) return null;
  const token = b64(randomBytes(24));
  const server = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (req.headers['x-admin-token'] !== token) return send(401, { error: 'token inválido' });
    if (req.method === 'GET' && req.url === '/status') return send(200, status(ctx));
    if (req.method === 'GET' && req.url === '/peers') return send(200, { self: ctx.net.self, peers: ctx.net.peerList() });
    if (req.method === 'POST' && req.url === '/cmd') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', async () => {
        try {
          const line = String(JSON.parse(body || '{}').line ?? '');
          send(200, { text: await command(ctx, line) });
        } catch (e) {
          send(200, { text: `erro: ${(e as Error).message}` });
        }
      });
      return;
    }
    send(404, { error: 'não encontrado' });
  });
  await new Promise<void>((r) => server.listen(ctx.port, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  // "beat" é renovado a cada 5 s: o cluster só considera este PID como supernó (e só o derruba) se o batimento
  // for recente — o Windows reaproveita PIDs de processos encerrados.
  const write = () =>
    writeFileSync(
      join(ctx.dataDir, 'admin.json'),
      JSON.stringify({ port, token, name: ctx.net.self.name, addr: ctx.net.self.addr, pid: process.pid, beat: Date.now() }, null, 2),
      { mode: 0o600 },
    );
  write();
  setInterval(() => {
    try {
      write();
    } catch {
      /* pasta apagada durante o encerramento */
    }
  }, 5000).unref();
  log.info(`admin em 127.0.0.1:${port} (token em admin.json)`);
  return server;
}

function status(ctx: AdminCtx) {
  const peers = ctx.net.peerList();
  return {
    name: ctx.net.self.name,
    addr: ctx.net.self.addr,
    key: ctx.net.self.key,
    id: ctx.net.selfId.toString('hex'),
    pid: process.pid,
    uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000),
    joined: ctx.net.joinedAt !== null,
    joinedVia: ctx.net.joinedVia,
    peers: {
      ativo: peers.filter((p) => p.state === 'ativo').length,
      quarentena: peers.filter((p) => p.state === 'quarentena').length,
      falhando: peers.filter((p) => p.state === 'falhando').length,
    },
    records: ctx.store.totals(),
    conns: { apps: ctx.stats.apps.size, anon: ctx.stats.anon, readsLast10min: ctx.net.reads.length },
  };
}

const HELP = `comandos:
  peers                       tabela de rotas (ativos, quarentena, falhando)
  conectados                  conexões abertas agora
  registros [tipo] [autor]    o que este supernó guarda (tipos: head, entry, backup)
  posts <autor>               log de um autor (prefixo da raiz serve)
  responsavel <chave>         os K supernós de uma chave (hex, log:<autor>, backup:<autor>)
  joins                       histórico de entradas e remoções
  stats                       disco, registros, uptime
  replicar | pingar           força a replicação / os pings agora
  bloquear <autor> [motivo]   moderação do operador: este supernó deixa de guardar o autor (só aqui)
  desbloquear <autor> | bloqueados
  teste-publicar [posts] [autores]   publica posts de teste (padrão 50 posts, 5 autores)
  teste-post [autor] <texto>  publica um post com o seu texto (autor de teste nº, padrão 1)
  teste-apagar <autor> <nº>   apaga o post nº daquele autor de teste
  teste-autores               lista os autores de teste deste supernó
  teste-perfil <nº> <nome> [exibição]  perfil + nome#tag do autor de teste (minera a tag de cada nome novo)
  perfil <autor>              perfil pela rede (o mais novo entre os responsáveis)
  nomes <nome>                busca por nome pela rede (lista nome#tag de todos)
  ler <autor>                 lê o log PELA REDE como o app vai ler: cabeça → entradas → corrente de prev
                              (autor = chave completa, prefixo, ou nº de um autor de teste deste supernó)
  teste-join-falso [n]        n pedidos de entrada com endereço que não existe`;

const ago = (s: number) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}min` : `${Math.round(s / 3600)}h`);
const kb = (b: number) => (b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`);
const short = (k: string) => `${k.slice(0, 8)}…`;

function table(rows: string[][]): string {
  if (!rows.length) return '(vazio)';
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (c ?? '').padEnd(w[i])).join('  ')).join('\n');
}

export async function command(ctx: AdminCtx, line: string): Promise<string> {
  const [cmd, ...args] = line.trim().split(/\s+/);
  const { net, store } = ctx;
  switch (cmd) {
    case '':
    case 'ajuda':
    case 'help':
      return HELP;
    case 'peers': {
      const ps = net.peerList();
      return (
        `eu: ${net.self.name} ${net.self.addr}\n` +
        `entrada na rede: ${net.joinedAt === null ? 'ainda não' : net.joinedVia ? `via ${net.joinedVia}` : 'primeiro da rede'}\n\n` +
        table([['nome', 'estado', 'último ok', 'falhas', 'bucket', 'origem', 'endereço'], ...ps.map((p) => [p.name, p.state, ago(p.lastOkAgoS), String(p.fails), String(p.bucket), p.via, p.addr])])
      );
    }
    case 'conectados': {
      const roots = [...ctx.stats.apps.values()];
      return [
        `apps autenticados (mailbox/backup): ${roots.length}${roots.length ? '\n  ' + roots.map(short).join('\n  ') : ''}`,
        `sessões anônimas abertas: ${ctx.stats.anon} (total desde o início: ${ctx.stats.anonTotal})`,
        `leituras anônimas nos últimos 10 min: ${net.reads.length} (sem identificar quem leu)`,
        `conexões de saída abertas para supernós: ${ctx.outbound().length}`,
      ].join('\n');
    }
    case 'registros': {
      const type = args.find((a) => ['head', 'entry', 'backup'].includes(a));
      const author = args.find((a) => a !== type);
      const rows = store.summary(type, author);
      if (!rows.length) return '(nenhum registro)';
      return table([
        ['tipo', 'autor', 'qtd', 'tamanho', 'apagados', 'situação'],
        ...rows.map((r) => [r.type, short(r.author), String(r.n), kb(r.bytes), String(r.deleted), r.handoff ? 'entregando (não sou mais responsável)' : 'responsável']),
      ]);
    }
    case 'posts': {
      const authors = store.authors(args[0] ?? '');
      if (!args[0]) return 'uso: posts <autor ou prefixo da raiz>  (veja "registros")';
      if (authors.length === 0) {
        return `este supernó não guarda nada desse autor (não é um dos responsáveis — veja "responsavel log:${args[0]}" ou o Banco geral)`;
      }
      if (authors.length > 1) return `prefixo ambíguo:\n  ${authors.join('\n  ')}`;
      const a = authors[0];
      const { head, entries } = store.log(a, 1, 200);
      const seqs = entries.map((e) => ('deleted' in e ? e.seq : Number((e as Rec).body.seq)));
      const max = head ? Number(head.body.seq) : 0;
      const holes = [];
      for (let s = 1; s <= max; s++) if (!seqs.includes(s)) holes.push(s);
      return (
        `autor ${a}\ncabeça: ${head ? `seq ${head.body.seq}` : '(não guardo)'}  ·  entradas aqui: ${entries.length}` +
        (holes.length ? `  ·  faltando: ${holes.slice(0, 20).join(', ')}${holes.length > 20 ? '…' : ''}` : '') +
        '\n\n' +
        entries
          .map((e) =>
            'deleted' in e
              ? `#${e.seq}  (apagado pelo autor)`
              : `#${e.body.seq}  ${new Date((e as Rec).ts).toISOString().slice(0, 19)}  ${e.body.kind === 'delete' ? `[apaga ${String(e.body.target).slice(0, 8)}…]` : String(e.body.text).slice(0, 100)}`,
          )
          .join('\n')
      );
    }
    case 'responsavel': {
      const arg = args[0] ?? '';
      if (!arg) return 'uso: responsavel <hex | log:<autor> | backup:<autor>>';
      const key = isHex32(arg) ? Buffer.from(arg, 'hex') : dhtKey(arg);
      const local = net.closest(key, net.k, true);
      return `chave ${key.toString('hex').slice(0, 16)}…\nresponsáveis (visão deste supernó): ${local.map((r) => r.name).join(', ')}`;
    }
    case 'joins': {
      const ev = net.joinEvents();
      return ev.length ? ev.map((e) => `${new Date(e.at).toISOString().slice(11, 19)}  ${e.who}  ${e.result}`).join('\n') : '(nenhum evento)';
    }
    case 'stats': {
      const s = status(ctx);
      return JSON.stringify(s, null, 2);
    }
    case 'replicar': {
      const r = await net.replicate();
      return `replicação feita: ${r.pushed} registro(s) enviados`;
    }
    case 'pingar':
      await net.pingAll();
      return 'pings feitos (veja "peers")';
    case 'teste-publicar':
      return testPublish(ctx, Number(args[0]) || 50, Number(args[1]) || 5);
    case 'ler':
      return readLogText(ctx, args[0] ?? '');
    case 'teste-perfil': {
      if (!/^\d+$/.test(args[0] ?? '') || !args[1]) return 'uso: teste-perfil <autor nº> <nome> [nome de exibição…]   ex.: teste-perfil 1 pedro Pedro M.';
      return testProfile(ctx, Number(args[0]), args[1], args.slice(2).join(' '));
    }
    case 'perfil': {
      const author = resolveAuthor(ctx, args[0] ?? '');
      if (Array.isArray(author)) return 'uso: perfil <autor: nº de teste, prefixo conhecido ou chave completa>';
      const p = await ctx.net.profile(author);
      if (!p) return 'nenhum responsável tem perfil desse autor';
      const b = p.rec.body;
      return `${b.display || b.name}  ${b.name}#${b.tag}\nbio: ${b.bio || '—'}\nfoto: ${b.photo || '—'}\natualizado: ${new Date(p.rec.ts).toISOString()}\nde: ${p.from.join(', ')}${p.stale.length ? `  ·  atrasados: ${p.stale.join(', ')}` : ''}\nautor: ${author}`;
    }
    case 'nomes': {
      if (!args[0]) return 'uso: nomes <nome>   (busca pela rede, como o app)';
      const list = await ctx.net.searchName(args[0]);
      return list.length ? list.map((x) => `${x.name}#${x.tag}  ${x.author}`).join('\n') : 'ninguém com esse nome';
    }
    case 'bloquear': {
      const author = resolveAuthor(ctx, args[0] ?? '');
      if (Array.isArray(author)) return 'uso: bloquear <autor (chave completa ou prefixo conhecido)> [motivo]';
      const n = ctx.store.block(author, args.slice(1).join(' '));
      return `este supernó não guarda mais ${short(author)} (${n} registro(s) apagados daqui). Os outros supernós não são afetados.`;
    }
    case 'desbloquear': {
      const author = resolveAuthor(ctx, args[0] ?? '');
      if (Array.isArray(author)) return 'uso: desbloquear <autor>';
      ctx.store.unblock(author);
      return `${short(author)} desbloqueado aqui (os registros voltam pela replicação e pela republicação do autor)`;
    }
    case 'bloqueados': {
      const l = ctx.store.blockedList();
      return l.length ? l.map((b) => `${b.author}  ${new Date(b.at).toISOString().slice(0, 10)}  ${b.reason}`).join('\n') : '(ninguém bloqueado neste supernó)';
    }
    case 'teste-autores':
      return testAuthors(ctx);
    case 'teste-post': {
      const n = /^\d+$/.test(args[0] ?? '') ? Number(args.shift()) : 1;
      return testPost(ctx, Math.min(Math.max(n, 1), 50), line.trim().replace(/^\S+\s*/, '').replace(/^\d+\s+/, ''));
    }
    case 'teste-apagar':
      if (!/^\d+$/.test(args[0] ?? '') || !/^\d+$/.test(args[1] ?? '')) return 'uso: teste-apagar <autor> <nº do post>   ex.: teste-apagar 1 3';
      return testDelete(ctx, Number(args[0]), Number(args[1]));
    case 'teste-join-falso':
      return fakeJoins(ctx, Math.min(Number(args[0]) || 1, 100));
    default:
      return `comando desconhecido: ${cmd}\n\n${HELP}`;
  }
}

/** Autores de teste (chaves só deste supernó, em DATA_DIR/test-authors.json). Nada de usuários reais. */
async function testPublish(ctx: AdminCtx, posts: number, authors: number): Promise<string> {
  const file = join(ctx.dataDir, 'test-authors.json');
  type A = TestAuthor;
  const list: A[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  while (list.length < authors) list.push({ seed: b64(randomBytes(32)), seq: 0, hash: '' });
  const out: string[] = [];
  let total = 0;
  for (let i = 0; i < authors; i++) {
    const n = Math.floor(posts / authors) + (i < posts % authors ? 1 : 0);
    if (!n) continue;
    const a = list[i];
    const seed = unb64(a.seed);
    const recs: Rec[] = [];
    for (let j = 0; j < n; j++) {
      a.seq++;
      const e = signRec(seed, 'entry', Date.now(), { seq: a.seq, prev: a.hash, kind: 'post', text: `post de teste ${a.seq} publicado por ${ctx.net.self.name}` });
      a.hash = recHash(e);
      (a.hashes ??= {})[a.seq] = a.hash;
      recs.push(e);
    }
    recs.push(signRec(seed, 'head', Date.now(), { seq: a.seq, hash: a.hash }));
    const r = await ctx.net.publish(recs);
    total += n;
    out.push(`autor ${short(b64(publicKey(seed)))}  +${n} posts (até #${a.seq})  →  ${r.nodes.join(', ') || 'nenhum supernó!'}`);
  }
  writeFileSync(file, JSON.stringify(list, null, 2));
  return `${total} post(s) publicados\n${out.join('\n')}`;
}

type TestAuthor = {
  seed: string;
  seq: number;
  hash: string;
  hashes?: Record<number, string>;
  /** Nome de usuário atual e a prova de cada nome já usado (a tag é da chave E do nome — tag v2). */
  name?: string;
  tags?: Record<string, { nonce: string; tag: string }>;
};
const authorsFile = (ctx: AdminCtx) => join(ctx.dataDir, 'test-authors.json');
const loadAuthors = (ctx: AdminCtx): TestAuthor[] => (existsSync(authorsFile(ctx)) ? JSON.parse(readFileSync(authorsFile(ctx), 'utf8')) : []);
const saveAuthors = (ctx: AdminCtx, list: TestAuthor[]) => writeFileSync(authorsFile(ctx), JSON.stringify(list, null, 2));

function testAuthors(ctx: AdminCtx): string {
  const list = loadAuthors(ctx);
  if (!list.length) return '(nenhum autor de teste ainda — use teste-post ou teste-publicar)';
  return list.map((a, i) => `${i + 1}  ${b64(publicKey(unb64(a.seed)))}  ${a.seq} entrada(s)${a.name ? `  ${a.name}#${a.tags?.[a.name]?.tag}` : ''}`).join('\n');
}

/** Um post com texto livre, do autor de teste nº `idx` (cria o autor se não existir). */
async function testPost(ctx: AdminCtx, idx: number, text: string): Promise<string> {
  if (!text.trim()) return 'uso: teste-post [autor] <texto>   ex.: teste-post 2 olá rede';
  if (text.length > 2000) return 'texto grande demais (máx. 2000 caracteres)';
  const list = loadAuthors(ctx);
  while (list.length < idx) list.push({ seed: b64(randomBytes(32)), seq: 0, hash: '' });
  const a = list[idx - 1];
  const seed = unb64(a.seed);
  a.seq++;
  const e = signRec(seed, 'entry', Date.now(), { seq: a.seq, prev: a.hash, kind: 'post', text });
  a.hash = recHash(e);
  (a.hashes ??= {})[a.seq] = a.hash;
  const r = await ctx.net.publish([e, signRec(seed, 'head', Date.now(), { seq: a.seq, hash: a.hash })]);
  saveAuthors(ctx, list);
  return `post #${a.seq} do autor ${idx} (${short(e.author)}) publicado em ${r.nodes.join(', ') || 'nenhum supernó!'}\nautor completo: ${e.author}`;
}

/** Apaga (entrada "delete" assinada) o post `seq` do autor de teste nº `idx`. */
async function testDelete(ctx: AdminCtx, idx: number, seq: number): Promise<string> {
  const list = loadAuthors(ctx);
  const a = list[idx - 1];
  if (!a) return `autor ${idx} não existe (veja teste-autores)`;
  const target = a.hashes?.[seq];
  if (!target) return `não sei o hash do post #${seq} do autor ${idx} (só dos publicados por este supernó depois desta versão)`;
  const seed = unb64(a.seed);
  a.seq++;
  const e = signRec(seed, 'entry', Date.now(), { seq: a.seq, prev: a.hash, kind: 'delete', target });
  a.hash = recHash(e);
  a.hashes![a.seq] = a.hash;
  const r = await ctx.net.publish([e, signRec(seed, 'head', Date.now(), { seq: a.seq, hash: a.hash })]);
  saveAuthors(ctx, list);
  return `post #${seq} do autor ${idx} apagado (entrada #${a.seq}) em ${r.nodes.join(', ') || 'nenhum supernó!'}`;
}

/** Perfil + entrada no índice de nomes para um autor de teste (minera a tag de cada nome novo, ~3 s em média). */
async function testProfile(ctx: AdminCtx, idx: number, rawName: string, display: string): Promise<string> {
  const name = normalizeName(rawName);
  if (!isValidName(name)) return 'nome inválido: 3 a 20 de a-z, 0-9, "_" e "." (sem começar/terminar com ponto)';
  const list = loadAuthors(ctx);
  while (list.length < idx) list.push({ seed: b64(randomBytes(32)), seq: 0, hash: '' });
  const a = list[idx - 1];
  const seed = unb64(a.seed);
  const author = b64(publicKey(seed));
  const t0 = Date.now();
  a.tags ??= {};
  if (!a.tags[name]) {
    const m = await mineTag(author, name);
    a.tags[name] = { nonce: m.nonce, tag: m.tag };
  }
  const t = a.tags[name];
  const mined = Date.now() - t0;
  const recs: Rec[] = [];
  const now = Date.now();
  const old = a.name && a.name !== name ? a.tags[a.name] : undefined;
  if (old) recs.push(signRec(seed, 'name', now, { name: a.name!, tag: old.tag, nonce: old.nonce, active: false }));
  recs.push(signRec(seed, 'name', now, { name, tag: t.tag, nonce: t.nonce, active: true }));
  recs.push(signRec(seed, 'profile', now, { name, display: display.trim().slice(0, 40), bio: '', photo: '', tag: t.tag, nonce: t.nonce }));
  const r = await ctx.net.publish(recs);
  a.name = name;
  saveAuthors(ctx, list);
  return `${name}#${t.tag} (autor ${idx}, ${short(author)}) publicado em ${r.nodes.join(', ')}${mined > 50 ? `  ·  tag minerada em ${mined} ms` : ''}`;
}

/** Resolve o autor: chave completa, nº de autor de teste deste supernó, ou prefixo conhecido aqui. */
function resolveAuthor(ctx: AdminCtx, arg: string): string | string[] {
  if (/^[A-Za-z0-9_-]{43}$/.test(arg)) return arg;
  const tests = loadAuthors(ctx).map((a) => b64(publicKey(unb64(a.seed))));
  if (/^\d{1,2}$/.test(arg) && tests[Number(arg) - 1]) return tests[Number(arg) - 1];
  const found = [...new Set([...tests.filter((t) => t.startsWith(arg)), ...ctx.store.authors(arg)])];
  return found.length === 1 ? found[0] : found;
}

async function readLogText(ctx: AdminCtx, arg: string): Promise<string> {
  if (!arg) return 'uso: ler <autor>   (chave completa, prefixo, ou nº de autor de teste deste supernó)';
  const author = resolveAuthor(ctx, arg);
  if (Array.isArray(author)) {
    return author.length ? `prefixo ambíguo:\n  ${author.join('\n  ')}` : 'autor desconhecido aqui — use a chave completa (43 caracteres)';
  }
  const t0 = Date.now();
  return formatLogRead(author, await ctx.net.readLog(author), Date.now() - t0);
}

/** Texto do resultado de "ler" (admin e observador). */
export function formatLogRead(author: string, r: LogRead, ms: number): string {
  const L: string[] = [`autor ${author}`, ''];
  L.push('1) CABEÇA (head) em cada supernó responsável — vale a de maior número:');
  for (const n of r.nodes) L.push(`     ${n.name.padEnd(6)} ${n.head === null ? '—' : `#${n.head}`}${n.note ? `  (${n.note})` : ''}`);
  if (!r.head) return [...L, '', ...r.notes].join('\n');
  L.push(`   → cabeça #${r.head.seq}, hash ${r.head.hash.slice(0, 12)}…  (de ${r.head.from.join(', ')})`, '');
  L.push('2) ENTRADAS baixadas por número (lotes de até 200), de quem tem a cabeça mais nova primeiro.', '');
  L.push('3) CORRENTE, da cabeça para trás: o hash de cada entrada tem que ser igual ao "prev" da seguinte:');
  let expect = r.head.hash;
  for (const e of r.entries) {
    const mark = e.status === 'ok' || e.status === 'apagado' ? '✓' : '✗';
    const what =
      e.status === 'faltando'
        ? 'FALTANDO em todos os responsáveis'
        : e.status === 'apagado'
          ? '(apagado pelo autor — só a marca)'
          : e.kind === 'delete'
            ? `[apaga a entrada ${String(e.target).slice(0, 8)}…]`
            : e.kind === 'like'
              ? `[curtiu o post ${String(e.target).slice(0, 8)}…]`
              : e.kind === 'reply'
                ? `[resposta a ${String(e.target).slice(0, 8)}…] "${String(e.text).slice(0, 50)}"`
                : `"${String(e.text).slice(0, 60)}"`;
    L.push(`   ${mark} #${String(e.seq).padEnd(4)} ${what}`);
    if (e.hash) {
      L.push(`          hash ${e.hash.slice(0, 12)}… ${e.status === 'ok' || e.status === 'apagado' ? '= esperado' : `≠ esperado ${expect.slice(0, 12)}…`}   prev → ${e.prev ? `${e.prev.slice(0, 12)}…` : '"" (primeira)'}   [veio de ${e.from}]`);
      expect = e.prev ?? '';
    }
  }
  L.push('', `resultado: ${r.verified ? 'corrente ÍNTEGRA' : 'corrente com PROBLEMA'} — ${r.entries.length} entrada(s), ${r.entries.filter((e) => e.status === 'apagado').length} apagada(s), ${ms} ms`);
  return [...L, ...r.notes.map((n) => `aviso: ${n}`)].join('\n');
}

async function fakeJoins(ctx: AdminCtx, n: number): Promise<string> {
  const results = await Promise.allSettled(
    Array.from({ length: n }, (_, i) => {
      const addr =
        ctx.transportMode === 'tor'
          ? Array.from(randomBytes(56), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')
          : `127.0.0.1:${1 + i}`;
      const rec = signNodeRecord(randomBytes(32), addr, `falso-${i + 1}`, Date.now());
      return ctx.net.handle('net.join', { rec });
    }),
  );
  return results
    .map((r, i) => `falso-${i + 1}: ${r.status === 'fulfilled' ? `ACEITO?! ${JSON.stringify(r.value)}` : `recusado — ${(r.reason as Error).message}`}`)
    .join('\n');
}
