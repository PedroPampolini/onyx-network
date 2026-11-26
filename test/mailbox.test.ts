import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { MAILBOX_TTL_MS, MAX_FROM_SENDER_PER_RECIPIENT, Mailbox } from '../src/mailbox/mailbox.ts';
import { b64, randomBytes } from '../src/protocol/crypto.ts';

const root = () => b64(randomBytes(32));
const mb = () => new Mailbox(new DatabaseSync(':memory:'));

test('mailbox: envelope vence em 14 dias e é limpo', () => {
  const m = mb();
  const a = root();
  const b = root();
  m.put(a, b, 'id-00000001', 'x', 1000);
  assert.equal(m.fetch(b, 10, 1000 + MAILBOX_TTL_MS - 1).length, 1);
  assert.equal(m.fetch(b, 10, 1000 + MAILBOX_TTL_MS).length, 0);
  assert.equal(m.purgeExpired(1000 + MAILBOX_TTL_MS), 1);
});

test('mailbox: limite de pendentes por remetente', () => {
  const m = mb();
  const a = root();
  const b = root();
  for (let i = 0; i < MAX_FROM_SENDER_PER_RECIPIENT; i++) m.put(a, b, `id-${String(i).padStart(8, '0')}`, 'x');
  assert.throws(() => m.put(a, b, 'id-99999999', 'x'), /limite/);
  m.put(root(), b, 'id-99999999', 'x'); // outro remetente ainda consegue
});

test('mailbox: validações de entrada', () => {
  const m = mb();
  const a = root();
  assert.throws(() => m.put(a, 'xyz', 'id-00000001', 'x'), /destinatário/);
  assert.throws(() => m.put(a, root(), 'a', 'x'), /id inválido/);
  assert.throws(() => m.put(a, root(), 'id-00000001', ''), /envelope/);
  assert.throws(() => m.put(a, a, 'id-00000001', 'x'), /si mesmo/);
  assert.throws(() => m.takeKeys('xyz'), /inválida/);
});

test('mailbox: ack só remove da própria caixa', () => {
  const m = mb();
  const a = root();
  const b = root();
  m.put(a, b, 'id-00000001', 'x');
  assert.equal(m.ack(a, ['id-00000001']).removed, 0);
  assert.equal(m.ack(b, ['id-00000001']).removed, 1);
});

test('mailbox: busca corta respostas grandes (cabe num frame)', () => {
  const m = mb();
  const b = root();
  const big = 'x'.repeat(60 * 1024);
  for (let i = 0; i < 10; i++) m.put(root(), b, `id-${String(i).padStart(8, '0')}`, big);
  const got = m.fetch(b, 50);
  assert.ok(got.length >= 1 && got.length < 10);
});
