import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { Backups } from '../src/backup/backup.ts';
import { Mailbox } from '../src/mailbox/mailbox.ts';
import { Network, type NetLimits, type NetTiming } from '../src/net/network.ts';
import { nodeId, signNodeRecord } from '../src/net/nodeRecord.ts';
import { dhtKey, logLabel, recHash, signRec, type Rec } from '../src/net/records.ts';
import { RecordStore } from '../src/net/store.ts';
import { makeTransport } from '../src/net/transport.ts';
import { cmpDist } from '../src/net/xor.ts';
import { mineTag } from '../src/net/tag.ts';
import { encodeCard, issueCard } from '../src/protocol/card.ts';
import { b64, publicKey, randomBytes } from '../src/protocol/crypto.ts';
import { Cards } from '../src/cards.ts';
import { ConnStats, startServer } from '../src/server.ts';
import { onion } from './helpers.ts';

/**
 * Rede de supernós em processo (transporte direto, prazos em ms). O mesmo código roda no cluster pelo Tor.
 */
const TIMING: NetTiming = {
  probationMs: 400,
  pingEveryMs: 100,
  // Folgado o bastante para a CPU ocupada (mineração de tag com Argon2 no mesmo processo) não derrubar ninguém.
  deadAfterMs: 2500,
  syncEveryMs: 250,
  graceMs: 300,
  joinCooldownMs: 100,
  joinRetryMs: 150,
  rpcTimeoutMs: 3000,
  limitWindowMs: 60_000,
};
const LIMITS: NetLimits = { joinsPerWindow: 20, perAnnouncerPerWindow: 20, discoverPerWindow: 200 };

type TNode = { name: string; net: Network; store: RecordStore; stop: () => void };
const all: TNode[] = [];
after(() => all.forEach((n) => n.stop()));

async function mkNode(name: string, seeds: string[], limits: NetLimits = LIMITS): Promise<TNode> {
  const db = new DatabaseSync(':memory:');
  const seed = randomBytes(32);
  const store = new RecordStore(db);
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
  const port = (wss.address() as { port: number }).port;
  const transport = makeTransport({ mode: 'direct', timeoutMs: TIMING.rpcTimeoutMs });
  net = new Network({
    self: signNodeRecord(seed, `127.0.0.1:${port}`, name, Date.now()),
    seed,
    db,
    store,
    transport,
    seeds,
    timing: TIMING,
    limits,
    allowDirect: true,
  });
  net.start();
  const n: TNode = {
    name,
    net,
    store,
    stop: () => {
      net!.stop();
      transport.close();
      wss.clients.forEach((c) => c.terminate());
      wss.close();
    },
  };
  all.push(n);
  return n;
}

async function waitFor(what: string, cond: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`tempo esgotado esperando: ${what}`);
}

const activeNames = (n: TNode) =>
  n.net
    .peerList()
    .filter((p) => p.state !== 'quarentena')
    .map((p) => p.name)
    .sort();

/** Os K supernós (vivos) que deveriam guardar uma chave, pela distância real. */
const responsible = (nodes: TNode[], dkey: Buffer, k = 3) =>
  [...nodes].sort((a, b) => cmpDist(dkey, nodeId(a.net.self.key), nodeId(b.net.self.key))).slice(0, k);

function authorLog(seed: Buffer, n: number): Rec[] {
  const recs: Rec[] = [];
  let prev = '';
  for (let s = 1; s <= n; s++) {
    const e = signRec(seed, 'entry', Date.now(), { seq: s, prev, kind: 'post', text: `post ${s}` });
    prev = recHash(e);
    recs.push(e);
  }
  recs.push(signRec(seed, 'head', Date.now(), { seq: n, hash: prev }));
  return recs;
}

test('rede de supernós: entrada, quarentena, réplicas, 7º supernó, queda', async (t) => {
  const nodes: TNode[] = [];
  nodes.push(await mkNode('sn1', []));
  for (let i = 2; i <= 6; i++) nodes.push(await mkNode(`sn${i}`, [nodes[0].net.self.addr]));

  await t.test('os 6 se conhecem (entrada pelo sn1 + anúncio + checagem de volta)', async () => {
    await waitFor('6/6', () => nodes.every((n) => activeNames(n).length === 5));
    // Durante a quarentena o sn1 não indica o supernó novo; depois, todos o conhecem.
    for (const n of nodes) assert.equal(n.net.peerList().filter((p) => p.state === 'quarentena').length, 0);
  });

  const authors = Array.from({ length: 12 }, () => randomBytes(32));
  await t.test('registros vão para os K=3 mais próximos', async () => {
    for (const a of authors) {
      const r = await nodes[1].net.publish(authorLog(a, 4));
      assert.equal(r.nodes.length, 3);
    }
    for (const a of authors) {
      const author = b64(publicKey(a));
      const resp = responsible(nodes, dhtKey(logLabel(author)));
      const holders = nodes.filter((n) => n.store.get('head', author));
      assert.deepEqual(holders.map((n) => n.name).sort(), resp.map((n) => n.name).sort());
    }
  });

  await t.test('ler um log pela rede: cabeça → entradas → corrente de prev (com post apagado e supernó atrasado)', async () => {
    const seed = randomBytes(32);
    const author = b64(publicKey(seed));
    const e1 = signRec(seed, 'entry', Date.now(), { seq: 1, prev: '', kind: 'post', text: 'um' });
    const e2 = signRec(seed, 'entry', Date.now(), { seq: 2, prev: recHash(e1), kind: 'post', text: 'dois (vou apagar)' });
    const e3 = signRec(seed, 'entry', Date.now(), { seq: 3, prev: recHash(e2), kind: 'post', text: 'três' });
    const h3 = signRec(seed, 'head', Date.now(), { seq: 3, hash: recHash(e3) });
    await nodes[1].net.publish([e1, e2, e3, h3]);
    const del = signRec(seed, 'entry', Date.now(), { seq: 4, prev: recHash(e3), kind: 'delete', target: recHash(e2) });
    const h4 = signRec(seed, 'head', Date.now(), { seq: 4, hash: recHash(del) });
    // Só 2 dos 3 responsáveis recebem a cabeça nova: o terceiro fica "atrasado".
    const resp = responsible(nodes, dhtKey(logLabel(author)));
    for (const n of resp.slice(0, 2)) await n.net.handle('rec.putMany', { recs: [del, h4] });

    const reader = nodes.find((n) => !resp.includes(n))!;
    const r = await reader.net.readLog(author);
    assert.equal(r.head!.seq, 4);
    assert.equal(r.verified, true, JSON.stringify(r));
    assert.deepEqual(r.entries.map((e) => `${e.seq}:${e.status}`), ['4:ok', '3:ok', '2:apagado', '1:ok']);
    // O terceiro aparece "atrasado" — a não ser que a replicação (a cada 250 ms no teste) já o tenha atualizado.
    const third = r.nodes.find((n) => n.name === resp[2].name)!;
    assert.ok(third.head === 4 || third.note === 'atrasado', JSON.stringify(third));
    assert.equal(JSON.stringify(r).includes('vou apagar'), false);
  });

  await t.test('perfil e busca por nome pela rede (dois "pedro", tags diferentes; prova falsa é recusada)', async () => {
    const people = await Promise.all(
      ['Pedro A', 'Pedro B'].map(async (display) => {
        const seed = randomBytes(32);
        const author = b64(publicKey(seed));
        const { nonce, tag } = await mineTag(author, 'pedro');
        const now = Date.now();
        await nodes[1].net.publish([
          signRec(seed, 'name', now, { name: 'pedro', tag, nonce, active: true }),
          signRec(seed, 'profile', now, { name: 'pedro', display, bio: '', photo: '', tag, nonce }),
        ]);
        return { seed, author, tag, nonce, display };
      }),
    );
    const nameKey = dhtKey('name:pedro');
    const reader = nodes.find((n) => !responsible(nodes, nameKey).includes(n))!;
    const found = await reader.net.searchName('Pédro');
    assert.deepEqual(found.map((f) => f.author).sort(), people.map((p) => p.author).sort());
    assert.deepEqual(found.map((f) => f.tag).sort(), people.map((p) => p.tag).sort());
    const prof = await reader.net.profile(people[0].author);
    assert.equal(prof!.rec.body.display, 'Pedro A');

    // Tag que não vem da prova: o supernó recusa (rec.putMany), e a busca não mostra.
    const liar = randomBytes(32);
    const bad = signRec(liar, 'name', Date.now(), { name: 'pedro', tag: people[0].tag, nonce: people[0].nonce, active: true });
    const r = (await responsible(nodes, nameKey)[0].net.handle('rec.putMany', { recs: [bad] })) as { results: { stored: boolean; reason?: string }[] };
    assert.equal(r.results[0].stored, false);
    assert.match(r.results[0].reason!, /prova da tag/);
    assert.equal((await reader.net.searchName('pedro')).length, 2);
  });

  await t.test('pedido de entrada com endereço falso é recusado; excesso bate no limite', async () => {
    const fake = signNodeRecord(randomBytes(32), '127.0.0.1:1', 'falso', Date.now());
    await assert.rejects(nodes[0].net.handle('net.join', { rec: fake }), /checagem de volta falhou/);

    const strict = await mkNode('rigido', [], { joinsPerWindow: 3, perAnnouncerPerWindow: 1, discoverPerWindow: 10 });
    const res = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => strict.net.handle('net.join', { rec: signNodeRecord(randomBytes(32), `127.0.0.1:${i + 2}`, `f${i}`, Date.now()) })),
    );
    const msgs = res.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'aceito'));
    assert.equal(msgs.filter((m) => /checagem/.test(m)).length, 3);
    assert.equal(msgs.filter((m) => /limite/.test(m)).length, 3);
    strict.stop();
  });

  await t.test('7º supernó entra por outro (sn4), é aceito por todos e recebe o que passou a ser dele', async () => {
    const sn7 = await mkNode('sn7', [nodes[3].net.self.addr]);
    nodes.push(sn7);
    await waitFor('7/7', () => nodes.every((n) => activeNames(n).length === 6));
    // Cada um checou o sn7 por conta própria (origem "anunciado por sn4" ou "descoberto").
    const sn1view = nodes[0].net.peerList().find((p) => p.name === 'sn7')!;
    assert.match(sn1view.via, /anunciado por sn4|descoberto/);

    const mine = authors.map((a) => b64(publicKey(a))).filter((au) => responsible(nodes, dhtKey(logLabel(au))).includes(sn7));
    assert.ok(mine.length > 0, 'com 12 autores, o sn7 deveria ser responsável por algum');
    await waitFor('replicação para o sn7', () => mine.every((au) => sn7.store.log(au, 1, 50).entries.length === 4 && sn7.store.get('head', au)));
    // Leitura pelo sn7 de dados publicados antes de ele existir:
    const r = (await sn7.net.handle('log.get', { author: mine[0], from: 1 })) as { entries: unknown[] };
    assert.equal(r.entries.length, 4);
    // Quem deixou de ser responsável entrega e apaga depois do prazo.
    await waitFor('entregas concluídas', () =>
      authors.every((a) => {
        const au = b64(publicKey(a));
        return nodes.filter((n) => n.store.get('head', au)).length === 3;
      }),
    );
  });

  await t.test('queda: sn3 some, os outros o removem e re-replicam', async () => {
    const sn3 = nodes[2];
    sn3.stop();
    const alive = nodes.filter((n) => n !== sn3);
    await waitFor('sn3 removido', () => alive.every((n) => !activeNames(n).includes('sn3')));
    await waitFor('3 cópias de novo', () =>
      authors.every((a) => {
        const au = b64(publicKey(a));
        return alive.filter((n) => n.store.get('head', au)).length >= 3;
      }),
    );
  });
});
