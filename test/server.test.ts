import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';

import { decodeVerifiedCard, encodeCard, issueCard } from '../src/protocol/card.ts';
import { b64, publicKey, randomBytes, signEd25519 } from '../src/protocol/crypto.ts';
import { initTranscript, respTranscript, verifyDeviceSig } from '../src/protocol/handshake.ts';
import { decodeVerifiedCert } from '../src/registry/certificate.ts';
import { Backups } from '../src/backup/backup.ts';
import { Mailbox } from '../src/mailbox/mailbox.ts';
import { Registry } from '../src/registry/registry.ts';
import { startServer } from '../src/server.ts';
import { newIdentity, onion, type TestIdentity } from './helpers.ts';

// Supernó de teste em memória, porta aleatória.
const rootSeed = randomBytes(32);
const deviceSeed = randomBytes(32);
const registryKey = b64(publicKey(rootSeed));
const nodeCard = issueCard(rootSeed, publicKey(deviceSeed), onion('s'), 'Supernó teste', Date.now());
const db = new DatabaseSync(':memory:');
const registry = new Registry(db, rootSeed, registryKey);
const mailbox = new Mailbox(db);
const port = 20000 + Math.floor(Math.random() * 20000);
const backups = new Backups(db);
const wss = await startServer({ port, registry, mailbox, backups, myCard: () => nodeCard, myCardEncoded: () => encodeCard(nodeCard), deviceSeed });
after(() => wss.close());

/** Cliente que faz o handshake como o app (lado I) e expõe rpc(). */
async function connect(me: TestIdentity) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  const frames: Record<string, unknown>[] = [];
  const waiters: ((f: Record<string, unknown>) => void)[] = [];
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString());
    const w = waiters.shift();
    if (w) w(f);
    else frames.push(f);
  });
  const next = () => new Promise<Record<string, unknown>>((r) => (frames.length ? r(frames.shift()!) : waiters.push(r)));
  await new Promise((r) => ws.once('open', r));

  const nI = b64(randomBytes(32));
  ws.send(JSON.stringify({ t: 'hello', card: encodeCard(me.card), nonce: nI }));
  const welcome = await next();
  assert.equal(welcome.t, 'welcome');
  const card = decodeVerifiedCard(String(welcome.card));
  assert.equal(card.root, registryKey);
  assert.ok(verifyDeviceSig(card, respTranscript(nI, String(welcome.nonce), card.onion, me.card.onion), String(welcome.sig)));
  ws.send(JSON.stringify({ t: 'auth', sig: b64(signEd25519(me.deviceSeed, initTranscript(nI, String(welcome.nonce), card.onion, me.card.onion))) }));

  let n = 0;
  const rpc = async (op: string, args: object = {}) => {
    const rid = String(++n);
    ws.send(JSON.stringify({ t: 'rpc', rid, op, args }));
    const r = await next();
    assert.equal(r.rid, rid);
    return r as { ok: boolean; result?: any; error?: string };
  };
  return { ws, rpc };
}

test('handshake + registro + busca por @username', async () => {
  const alice = newIdentity(onion('a'), 'Alice');
  const bob = newIdentity(onion('b'), 'Bob');
  const a = await connect(alice);
  const b = await connect(bob);

  assert.deepEqual((await a.rpc('uname.check', { username: 'Alice' })).result, { username: 'alice', available: true });
  const reg = await a.rpc('uname.register', { username: 'Alice' });
  assert.ok(reg.ok, reg.error);
  assert.equal(decodeVerifiedCert(reg.result.cert, registryKey).root, alice.card.root);

  const taken = await b.rpc('uname.register', { username: 'ALICE' });
  assert.equal(taken.ok, false);
  assert.match(taken.error!, /já está em uso/);

  const found = await b.rpc('uname.lookup', { username: '@alice' });
  assert.ok(found.ok);
  assert.equal(decodeVerifiedCard(found.result.card).onion, alice.card.onion);

  assert.equal((await a.rpc('uname.mine')).result.cert, reg.result.cert);
  assert.equal((await b.rpc('uname.mine')).result.cert, null);
  a.ws.close();
  b.ws.close();
});

test('rejeita quem não prova a identidade', async () => {
  const eve = newIdentity(onion('e'), 'Eve');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ t: 'hello', card: encodeCard(eve.card), nonce: b64(randomBytes(32)) }));
  await new Promise((r) => ws.once('message', r));
  ws.send(JSON.stringify({ t: 'auth', sig: b64(randomBytes(64)) }));
  const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)));
  assert.equal(code, 4003);
});

test('RPC antes do handshake fecha a conexão', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ t: 'rpc', rid: '1', op: 'uname.check', args: { username: 'x' } }));
  const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)));
  assert.equal(code, 4003);
});

test('mailbox: depositar para quem está offline, buscar e confirmar', async () => {
  const alice = newIdentity(onion('m'), 'Alice');
  const bob = newIdentity(onion('n'), 'Bob');
  const a = await connect(alice);
  const put = await a.rpc('mbox.put', { to: bob.card.root, id: 'msg-00000001', env: 'cifrado-1' });
  assert.ok(put.ok, put.error);
  assert.ok((await a.rpc('mbox.put', { to: bob.card.root, id: 'msg-00000001', env: 'cifrado-1' })).ok); // idempotente
  assert.equal((await a.rpc('mbox.put', { to: alice.card.root, id: 'msg-00000002', env: 'x' })).ok, false);
  a.ws.close();

  const b = await connect(bob);
  const got = await b.rpc('mbox.fetch', { limit: 10 });
  assert.deepEqual(
    got.result.envelopes.map((e: { id: string; from: string; env: string }) => [e.id, e.from, e.env]),
    [['msg-00000001', alice.card.root, 'cifrado-1']],
  );
  assert.equal((await b.rpc('mbox.ack', { ids: ['msg-00000001'] })).result.removed, 1);
  assert.equal((await b.rpc('mbox.fetch')).result.envelopes.length, 0);
  b.ws.close();
});

test('pacotes de chaves: uso único, depois o de reserva', async () => {
  const carol = newIdentity(onion('o'), 'Carol');
  const dave = newIdentity(onion('p'), 'Dave');
  const c = await connect(carol);
  const r = await c.rpc('keys.put', { bundles: [{ kid: 1, bundle: 'b1' }, { kid: 2, bundle: 'b2' }], fallback: 'fb' });
  assert.equal(r.result.count, 2);
  c.ws.close();

  const d = await connect(dave);
  const res = [];
  for (let i = 0; i < 4; i++) res.push((await d.rpc('keys.get', { root: carol.card.root })).result);
  assert.deepEqual(
    res.map((x) => [x.bundle, x.oneTime]),
    [['b1', true], ['b2', true], ['fb', false], ['fb', false]],
  );
  assert.equal((await d.rpc('keys.get', { root: dave.card.root })).result, null);
  d.ws.close();
});

test('card.get devolve o cartão mais recente; um mais antigo não substitui', async () => {
  const id = newIdentity(onion('p'), 'Paula');
  const a = await connect(id);
  a.ws.close();
  // Mesmo dono, aparelho novo (restaurou a frase): .onion e chave de aparelho diferentes, cartão mais novo.
  const deviceSeed2 = randomBytes(32);
  const newer = { rootSeed: id.rootSeed, deviceSeed: deviceSeed2, card: issueCard(id.rootSeed, publicKey(deviceSeed2), onion('q'), 'Paula', Date.now() + 1000) };
  const b = await connect(newer);
  b.ws.close();
  const other = await connect(newIdentity(onion('r')));
  const got = await other.rpc('card.get', { root: id.card.root });
  assert.equal(decodeVerifiedCard(got.result.card).onion, onion('q'));
  // O aparelho antigo reconecta com o cartão velho: não volta a valer.
  (await connect(id)).ws.close();
  assert.equal(decodeVerifiedCard((await other.rpc('card.get', { root: id.card.root })).result.card).onion, onion('q'));
  assert.equal((await other.rpc('card.get', { root: 'x'.repeat(43) })).result.card, null);
  other.ws.close();
});

test('backup: só o dono lê; versão mais antiga é recusada', async () => {
  const me = newIdentity(onion('t'));
  const c = await connect(me);
  assert.equal((await c.rpc('backup.get')).result, null);
  assert.ok((await c.rpc('backup.put', { blob: 'obk1.AAAA', ts: 2000 })).ok);
  const old = await c.rpc('backup.put', { blob: 'obk1.BBBB', ts: 1000 });
  assert.equal(old.ok, false);
  assert.equal((await c.rpc('backup.put', { blob: 'não é backup', ts: 3000 })).ok, false);
  assert.deepEqual((await c.rpc('backup.get')).result, { blob: 'obk1.AAAA', ts: 2000 });
  c.ws.close();
  const stranger = await connect(newIdentity(onion('u')));
  assert.equal((await stranger.rpc('backup.get')).result, null);
  stranger.ws.close();
});
