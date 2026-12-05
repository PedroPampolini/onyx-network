import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { Backups } from '../src/backup/backup.ts';
import { Mailbox } from '../src/mailbox/mailbox.ts';
import { countBand, Network, type NetTiming } from '../src/net/network.ts';
import { signNodeRecord } from '../src/net/nodeRecord.ts';
import { recHash, signRec } from '../src/net/records.ts';
import { RecordStore } from '../src/net/store.ts';
import { makeTransport } from '../src/net/transport.ts';
import { Observer } from '../src/observer/observer.ts';
import { COMMANDS, helpText, matches, parseNodes, runQuery, tokenize } from '../src/observer/query.ts';
import { encodeCard, issueCard } from '../src/protocol/card.ts';
import { b64, publicKey, randomBytes } from '../src/protocol/crypto.ts';
import { Cards } from '../src/cards.ts';
import { ConnStats, startServer } from '../src/server.ts';
import { onion } from './helpers.ts';

const TIMING: NetTiming = {
  probationMs: 200,
  pingEveryMs: 80,
  deadAfterMs: 60_000,
  syncEveryMs: 200,
  graceMs: 60_000,
  joinCooldownMs: 50,
  joinRetryMs: 100,
  rpcTimeoutMs: 3000,
  limitWindowMs: 60_000,
};
const stops: (() => void)[] = [];
after(() => stops.forEach((s) => s()));

async function mkNode(name: string, seeds: string[], timing: NetTiming = TIMING) {
  const db = new DatabaseSync(':memory:');
  const seed = randomBytes(32);
  let net: Network | null = null;
  const card = issueCard(seed, publicKey(randomBytes(32)), onion('x'), name, Date.now());
  const wss = await startServer({
    port: 0,
    cards: new Cards(db),
    mailbox: new Mailbox(db),
    backups: new Backups(db),
    myCard: () => card,
    myCardEncoded: () => encodeCard(card),
    deviceSeed: randomBytes(32),
    net: () => net,
    stats: new ConnStats(),
  });
  const transport = makeTransport({ mode: 'direct', timeoutMs: 3000 });
  net = new Network({
    self: signNodeRecord(seed, `127.0.0.1:${(wss.address() as { port: number }).port}`, name, Date.now()),
    seed,
    db,
    store: new RecordStore(db),
    transport,
    seeds,
    timing,
    limits: { joinsPerWindow: 50, perAnnouncerPerWindow: 50, discoverPerWindow: 500 },
    allowDirect: true,
  });
  net.start();
  const stop = () => {
    net!.stop();
    transport.close();
    wss.clients.forEach((c) => c.terminate());
    wss.close();
  };
  stops.push(stop);
  return { name, net, stop };
}

async function waitFor(what: string, cond: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`tempo esgotado: ${what}`);
}

test('observador: vê a rede por amostragem, estima o tamanho, mede divulgação e vida', async () => {
  const nodes = [await mkNode('sn1', [])];
  for (let i = 2; i <= 10; i++) nodes.push(await mkNode(`sn${i}`, [nodes[0].net.self.addr]));
  // Com 10, a busca pelo próprio ID não basta (devolve só 8): o refresh com ID aleatório completa a malha.
  await waitFor('10 supernós se conhecem', () => nodes.every((n) => n.net.activePeers().length === 9), 40_000);

  const transport = makeTransport({ mode: 'direct', timeoutMs: 3000 });
  stops.push(() => transport.close());
  const odb = new DatabaseSync(':memory:');
  const obs = new Observer({ db: odb, transport, seeds: [nodes[4].net.self.addr], allowDirect: true });

  for (let i = 0; i < 25; i++) await obs.step();
  const st = obs.state();
  assert.equal(st.seen, 10);
  assert.ok(st.alive >= 9, `vivos: ${st.alive}`);
  // Estimativa estatística: com 10 supernós, deve cair numa faixa razoável.
  assert.ok(st.estimate! >= 3 && st.estimate! <= 40, `estimativa ${st.estimate}`);

  // Divulgação: todos conhecem o sn7.
  const sn7 = nodes[6].net.self.key;
  const p = await obs.propagation(sn7);
  assert.equal(p.know.length, p.asked.length);

  // Explorar: pede os vizinhos (net.seeds) e grava as arestas dele.
  const ex = await obs.explore(sn7);
  assert.equal(ex.neighbors.length, 9);
  assert.equal(obs.edgeList().filter((e) => e.a === sn7).length, 9);
  assert.ok(obs.nodes().find((n) => n.key === sn7)!.exploredAt);

  // net.status: só agregados.
  const st1 = (await obs.fetchStatus(nodes[0].net.self.key)) as any;
  assert.equal(st1.joined, true);
  assert.equal(st1.peers.active, 9);
  assert.equal(st1.reads10m, '<5');
  assert.equal(obs.nodes().find((n) => n.key === nodes[0].net.self.key)!.status!.name, 'sn1');

  // Consultas.
  const q = (line: string) => runQuery(line, { obs, sql: (x) => odb.prepare(x).all() as Record<string, unknown>[] });
  const vivos = await q('nodes where alive = yes order by name');
  assert.ok(vivos.table!.rows.length >= 9);
  assert.equal((await q('nodes where name = sn7')).table!.rows.length, 1);
  assert.match((await q('neighbors sn7')).text!, /conhece \(9\)/);
  const box = await q(`mailbox ${b64(randomBytes(32))}`);
  assert.equal(box.table!.rows.length, 3);
  assert.equal((await q('sql SELECT COUNT(*) AS n FROM obs_nodes')).table!.rows[0][0], 10);
  await assert.rejects(q('sql DELETE FROM obs_nodes'), /só SELECT/);
  await assert.rejects(q('nodes where made_up = 1'), /campo inválido/);
  await assert.rejects(q('frobnicate'), /comando desconhecido/);
  assert.match((await q('help')).text!, /explore <nó>/);
  assert.match((await q('help nodes')).text!, /order by/);
  assert.match((await q('help fields')).text!, /knownby/);
  const cols = await q('nodes where knows >= 9 order by name desc limit 1 cols name,knows');
  assert.deepEqual(cols.table!.cols, ['name', 'knows']);
  assert.equal(cols.table!.rows.length, 1);
  assert.equal((await q('edges from sn7')).table!.rows.length, 9);

  // Saúde de um autor, como o "ler" do admin.
  const seed = randomBytes(32);
  const e1 = signRec(seed, 'entry', Date.now(), { seq: 1, prev: '', kind: 'post', text: 'oi' });
  await nodes[2].net.publish([e1, signRec(seed, 'head', Date.now(), { seq: 1, hash: recHash(e1) })]);
  const r = await obs.author(e1.author);
  assert.equal(r.verified, true);
  assert.equal(r.head!.seq, 1);

  // Um supernó cai: o teste de vida mostra.
  nodes[8].stop();
  assert.equal(await obs.checkAlive(nodes[8].net.self.key), false);
  assert.equal(obs.state().dead, 1);
  const al = obs.alerts();
  assert.ok(al.some((a) => a.level === 'critical' && a.node === 'sn9'), JSON.stringify(al));
  assert.ok(obs.timeline(nodes[8].net.self.key).length >= 1);
  assert.equal((await q('alerts')).table!.rows[0][0], 'critical');
  assert.equal(obs.snapshot().kind, 'onyx-observer-snapshot');
  assert.match((await q('forget dead')).text!, /sn9/);
  assert.equal(obs.state().seen, 9);

  // add: pelo endereço, com o desafio assinado (supernó que ninguém passou adiante ainda).
  obs.forget([nodes[9].net.self.key]);
  assert.equal(obs.state().seen, 8);
  assert.match((await q(`add ${nodes[9].net.self.addr}`)).text!, /acrescentado/);
  assert.equal(obs.nodes().find((n) => n.key === nodes[9].net.self.key)!.alive, true);
  assert.match((await q(`add ${nodes[9].net.self.addr}`)).text!, /já era conhecido/);
  await assert.rejects(q(`add ${nodes[8].net.self.addr}`)); // fora do ar
});

test('observador: faixas de contagem e sintaxe das consultas', () => {
  assert.equal(countBand(0), '<5');
  assert.equal(countBand(4), '<5');
  assert.equal(countBand(5), '5–19');
  assert.equal(countBand(250), '100–499');
  assert.equal(countBand(9999), '500+');

  assert.deepEqual(tokenize('nos onde nome = "sn 1" e rtt>20'), ['nos', 'onde', 'nome', '=', 'sn 1', 'e', 'rtt>20']);
  const p = parseNodes(['where', 'rtt>2000', 'and', 'alive', '=', 'yes', 'order', 'by', 'rtt', 'desc', 'limit', '3']);
  assert.deepEqual(p.where, [
    { f: 'rtt', op: '>', v: '2000' },
    { f: 'alive', op: '=', v: 'yes' },
  ]);
  assert.deepEqual(p.order, { f: 'rtt', desc: true });
  assert.equal(p.limit, 3);

  assert.equal(matches(2500, '>', '2000'), true);
  assert.equal(matches(null, '>', '2000'), false);
  assert.equal(matches('Pi-Casa', '~', 'casa'), true);
  assert.equal(matches('yes', '=', 'YES'), true);
  // Faixas comparam pelo começo: "20–99" >= 20; "<5" < 5.
  assert.equal(matches('20–99', '>=', '20'), true);
  assert.equal(matches('<5', '<', '5'), true);
  assert.equal(matches('<5', '=', '<5'), true);

  // Todo comando tem ajuda própria, e o guia geral cita todos.
  for (const c of COMMANDS) {
    assert.match(helpText(c.name), /Exemplos/);
    assert.ok(helpText().includes(c.syntax), c.name);
  }
  assert.equal(matches(null, '=', '-'), true);
});

test('observador: fila de quarentena (net.pending) e página da raiz do .onion', async () => {
  // Quarentena longa: o segundo supernó fica "pediu entrada" no primeiro.
  const slow = { ...TIMING, probationMs: 60_000 };
  const a = await mkNode('pa', [], slow);
  const b = await mkNode('pb', [a.net.self.addr], slow);
  await waitFor('pb pediu entrada', () => b.net.joinedAt !== null, 15_000);

  const transport = makeTransport({ mode: 'direct', timeoutMs: 3000 });
  stops.push(() => transport.close());
  const obs = new Observer({ db: new DatabaseSync(':memory:'), transport, seeds: [a.net.self.addr], allowDirect: true });
  await obs.step();
  // net.seeds (o que o app e os supernós usam) não passa adiante quem está em quarentena…
  const ex = await obs.explore(a.net.self.key);
  assert.deepEqual(ex.neighbors, []);
  // …mas a fila aparece para quem observa, com o tempo que falta.
  assert.deepEqual(ex.pending, ['pb']);
  const pend = obs.state().pending;
  assert.equal(pend.length, 1);
  assert.equal(pend[0].a, a.net.self.key);
  assert.equal(pend[0].b, b.net.self.key);
  assert.ok(pend[0].until > Date.now() + 30_000);
  const q = (line: string) => runQuery(line, { obs });
  assert.equal((await q('nodes where pending = yes')).table!.rows.length, 1);
  assert.equal((await q('pending pa')).table!.rows[0][0], 'pb');

  // GET / do .onion: página do Onyx, sem script, com o link para baixar o app.
  const res = await fetch(`http://${a.net.self.addr}/`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /ONYX/);
  assert.match(html, /github\.com\/PedroPampolini\/onyx-network\/releases\/latest/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
});
