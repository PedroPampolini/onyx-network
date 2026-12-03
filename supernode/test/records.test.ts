import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { canon } from '../src/net/canon.ts';
import { checkRec, recHash, signRec, type Rec } from '../src/net/records.ts';
import { RecordStore } from '../src/net/store.ts';
import { randomBytes } from '../src/protocol/crypto.ts';

const post = (seed: Buffer, seq: number, prev: string, text = `post ${seq}`) => signRec(seed, 'entry', Date.now(), { seq, prev, kind: 'post', text });

test('JSON canônico: ordem de chaves, sem float, escapes do JSON.stringify', () => {
  assert.equal(canon({ b: 1, a: 'x"\n', c: [true, null] }), '{"a":"x\\"\\n","b":1,"c":[true,null]}');
  assert.throws(() => canon({ a: 1.5 }));
  assert.throws(() => canon({ A: 1 }));
});

test('registro assinado: válido, adulterado, autor trocado', () => {
  const seed = randomBytes(32);
  const e = post(seed, 1, '');
  assert.equal(checkRec(e).slot, '0000000001');
  assert.throws(() => checkRec({ ...e, body: { ...e.body, text: 'outro' } }), /assinatura/);
  assert.throws(() => checkRec({ ...e, author: signRec(randomBytes(32), 'head', 1, { seq: 0, hash: '' }).author }), /assinatura/);
  assert.throws(() => checkRec({ ...e, extra: 1 }), /inválido/);
  assert.throws(() => checkRec(signRec(seed, 'entry', Date.now(), { seq: 2, prev: '', kind: 'post', text: 'x' })), /prev/);
  assert.throws(() => checkRec(signRec(seed, 'entry', Date.now(), { seq: 1, prev: '', kind: 'post', text: 'x'.repeat(2001) })), /post inválido/);
  assert.throws(() => checkRec(signRec(seed, 'entry', Date.now() + 2 * 86400e3, { seq: 1, prev: '', kind: 'post', text: 'x' })), /futuro/);
});

test('armazenamento: cabeça só avança, entrada é imutável, backup por data', () => {
  const store = new RecordStore(new DatabaseSync(':memory:'));
  const seed = randomBytes(32);
  const e1 = post(seed, 1, '');
  const e2 = post(seed, 2, recHash(e1));
  assert.equal(store.put(checkRec(e1)).stored, true);
  assert.equal(store.put(checkRec(e1)).stored, false);
  assert.match(store.put(checkRec(post(seed, 1, '', 'versão forjada'))).reason!, /conflito/);
  store.put(checkRec(e2));

  const h2 = signRec(seed, 'head', Date.now(), { seq: 2, hash: recHash(e2) });
  const h1 = signRec(seed, 'head', Date.now(), { seq: 1, hash: recHash(e1) });
  assert.equal(store.put(checkRec(h2)).stored, true);
  assert.match(store.put(checkRec(h1)).reason!, /mais recente/);
  assert.equal(Number(store.get('head', e1.author)!.body.seq), 2);

  const b1 = signRec(seed, 'backup', 1000, { blob: 'obk1.AAAA' });
  const b0 = signRec(seed, 'backup', 900, { blob: 'obk1.BBBB' });
  assert.equal(store.put(checkRec(b1)).stored, true);
  assert.equal(store.put(checkRec(b0)).stored, false);

  const log = store.log(e1.author, 1, 50);
  assert.equal(log.entries.length, 2);
  assert.equal(store.want([{ id: `entry|${e1.author}|0000000003`, type: 'entry', author: e1.author, slot: '0000000003', ver: 0 }]).length, 1);
  assert.equal(store.want([{ id: `head|${e1.author}|`, type: 'head', author: e1.author, slot: '', ver: 2 }]).length, 0);
  assert.equal(store.want([{ id: `head|${e1.author}|`, type: 'head', author: e1.author, slot: '', ver: 3 }]).length, 1);
});

test('apagar: some o conteúdo e o post não "ressuscita" pela replicação', () => {
  const store = new RecordStore(new DatabaseSync(':memory:'));
  const seed = randomBytes(32);
  const e1 = post(seed, 1, '', 'vou apagar isto');
  const del = signRec(seed, 'entry', Date.now(), { seq: 2, prev: recHash(e1), kind: 'delete', target: recHash(e1) });
  store.put(checkRec(e1));
  store.put(checkRec(del));
  let entries = store.log(e1.author, 1, 50).entries;
  // A marca guarda o elo (prev) para a corrente continuar verificável depois do apagamento.
  assert.deepEqual(entries[0], { seq: 1, hash: recHash(e1), prev: '', deleted: true });
  assert.equal(JSON.stringify(entries).includes('vou apagar'), false);

  // Outro supernó, que recebe o apagamento antes do post:
  const other = new RecordStore(new DatabaseSync(':memory:'));
  other.put(checkRec(del));
  other.put(checkRec(e1));
  entries = other.log(e1.author, 1, 50).entries;
  assert.equal(JSON.stringify(entries).includes('vou apagar'), false);
  assert.equal([...other.groups().values()].flat().some((i) => i.slot === '0000000001'), false);
});

test('cota por autor: apaga as entradas mais antigas', () => {
  const store = new RecordStore(new DatabaseSync(':memory:'), 3000);
  const seed = randomBytes(32);
  let prev = '';
  const all: Rec[] = [];
  for (let s = 1; s <= 10; s++) {
    const e = post(seed, s, prev, 'x'.repeat(300));
    prev = recHash(e);
    all.push(e);
    assert.equal(store.put(checkRec(e)).stored, true);
  }
  const seqs = store.log(all[0].author, 1, 50).entries.map((e) => Number((e as Rec).body.seq));
  assert.ok(seqs.length < 10 && seqs.length > 0);
  assert.equal(seqs[seqs.length - 1], 10);
});
