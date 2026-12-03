import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { checkRec, dhtKey, recHash, signRec } from '../src/net/records.ts';
import { RecordStore } from '../src/net/store.ts';
import { b64, publicKey, randomBytes } from '../src/protocol/crypto.ts';

/** 5d: resposta e curtida são entradas no log de QUEM interage; o "ref" no índice do post é o atalho. */
const alice = randomBytes(32);
const bob = randomBytes(32);
const aliceKey = b64(publicKey(alice));
const post = signRec(alice, 'entry', 1000, { seq: 1, prev: '', kind: 'post', text: 'olá rede' });
const postHash = recHash(post);

test('entradas de resposta e curtida: formato', () => {
  const reply = signRec(bob, 'entry', 2000, { seq: 1, prev: '', kind: 'reply', text: 'oi!', to: postHash, to_author: aliceKey });
  const like = signRec(bob, 'entry', 2001, { seq: 2, prev: recHash(reply), kind: 'like', to: postHash, to_author: aliceKey });
  assert.equal(checkRec(reply).rec.body.kind, 'reply');
  assert.equal(checkRec(like).rec.body.kind, 'like');
  assert.throws(() => checkRec(signRec(bob, 'entry', 1, { seq: 1, prev: '', kind: 'reply', text: 'sem alvo' })), /resposta inválida/);
  assert.throws(() => checkRec(signRec(bob, 'entry', 1, { seq: 1, prev: '', kind: 'like', to: postHash, to_author: aliceKey, text: 'x' })), /curtida inválida/);
  assert.throws(() => checkRec(signRec(bob, 'entry', 1, { seq: 1, prev: '', kind: 'post', text: 'x', to: postHash, to_author: aliceKey })), /post inválido/);
});

test('moderação do operador: bloquear apaga o autor daqui, recusa o que vier e nem pede na replicação', () => {
  const store = new RecordStore(new DatabaseSync(':memory:'));
  const info = checkRec(post);
  assert.equal(store.put(info).stored, true);
  assert.equal(store.block(aliceKey, 'spam'), 1);
  assert.equal(store.log(aliceKey, 1, 50).entries.length, 0);
  assert.match(store.put(info).reason!, /não guarda este autor/);
  assert.deepEqual(store.want([{ id: `entry|${aliceKey}|0000000001`, type: 'entry', author: aliceKey, slot: '0000000001', ver: 0 }]), []);
  assert.equal(store.blockedList()[0].reason, 'spam');
  store.unblock(aliceKey);
  assert.equal(store.put(info).stored, true);
});

test('índice de interações: refs ativas, desfazer, e chave pelo post', () => {
  const store = new RecordStore(new DatabaseSync(':memory:'));
  const ref = (seed: Buffer, ts: number, seq: number, kind: 'reply' | 'like', active: boolean, text?: string) =>
    signRec(seed, 'ref', ts, {
      to: postHash,
      to_author: aliceKey,
      kind,
      seq,
      hash: b64(randomBytes(32)),
      active,
      ...(text !== undefined ? { text } : {}),
    });
  const r1 = checkRec(ref(bob, 2000, 1, 'reply', true, 'oi!'));
  assert.equal(r1.dkey.toString('hex'), dhtKey(`refs:${postHash}`).toString('hex'));
  store.put(r1);
  const like = ref(bob, 2001, 2, 'like', true);
  store.put(checkRec(like));
  const carol = randomBytes(32);
  store.put(checkRec(ref(carol, 2002, 1, 'like', true)));
  assert.equal(store.refs(r1.dkey.toString('hex')).length, 3);

  // Descurtir: a mesma (autor, seq) com active:false e ts maior substitui.
  store.put(checkRec(signRec(bob, 'ref', 3000, { ...like.body, active: false })));
  const left = store.refs(r1.dkey.toString('hex'));
  assert.equal(left.length, 2);
  assert.equal(left.filter((r) => r.body.kind === 'like').length, 1);

  assert.throws(() => checkRec(ref(bob, 1, 3, 'reply', true)), /resposta inválida/);
  assert.throws(() => checkRec(signRec(bob, 'ref', 1, { to: postHash, to_author: aliceKey, kind: 'repost', seq: 1, hash: postHash, active: true })), /tipo/);
});
