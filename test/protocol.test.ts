import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decodeVerifiedCard, encodeCard } from '../src/protocol/card.ts';
import { b64, publicKey, signEd25519, unb64, verifyEd25519 } from '../src/protocol/crypto.ts';
import { initTranscript, respTranscript, verifyDeviceSig } from '../src/protocol/handshake.ts';
import { newIdentity, onion } from './helpers.ts';

const hex = (s: string) => Buffer.from(s, 'hex');

test('Ed25519 RFC 8032 vetor 1', () => {
  const sk = hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  assert.equal(publicKey(sk).toString('hex'), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  const sig = signEd25519(sk, Buffer.alloc(0));
  assert.equal(
    sig.toString('hex'),
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  );
  assert.ok(verifyEd25519(publicKey(sk), Buffer.alloc(0), sig));
  assert.ok(!verifyEd25519(publicKey(sk), Buffer.from([1]), sig));
});

test('base64url sem padding e rejeita lixo', () => {
  for (let n = 0; n < 40; n++) {
    const d = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37) & 0xff));
    assert.deepEqual(unb64(b64(d)), d);
    assert.ok(!b64(d).includes('='));
  }
  assert.throws(() => unb64('ab+c'));
});

test('cartão: ida e volta (um "uc" antigo, do cartório da Fase 3, é aceito e ignorado)', () => {
  const a = newIdentity(onion('a'), 'Pedro Ç ✓');
  assert.deepEqual(decodeVerifiedCard(encodeCard(a.card)), a.card);
  const withUc = { ...a.card, uc: 'onyxu1:xyz' };
  assert.deepEqual(decodeVerifiedCard(encodeCard(withUc)), withUc);
});

test('cartão adulterado é rejeitado', () => {
  const a = newIdentity(onion('a'), 'Lia');
  assert.throws(() => decodeVerifiedCard(encodeCard({ ...a.card, onion: onion('b') })), /assinatura/);
  assert.throws(() => decodeVerifiedCard(encodeCard({ ...a.card, name: 'Outra' })), /assinatura/);
  assert.throws(() => decodeVerifiedCard('onyx1:!!!'), /corrompido/);
  assert.throws(() => decodeVerifiedCard('outra-coisa'), /não é um cartão/);
});

test('transcrições do handshake amarram nonces e onions', () => {
  const r = newIdentity(onion('b'), 'R');
  const nI = b64(Buffer.alloc(32, 1));
  const nR = b64(Buffer.alloc(32, 2));
  const sig = b64(signEd25519(r.deviceSeed, respTranscript(nI, nR, onion('b'), onion('a'))));
  assert.ok(verifyDeviceSig(r.card, respTranscript(nI, nR, onion('b'), onion('a')), sig));
  assert.ok(!verifyDeviceSig(r.card, respTranscript(nR, nI, onion('b'), onion('a')), sig));
  assert.ok(!verifyDeviceSig(r.card, respTranscript(nI, nR, onion('b'), onion('c')), sig));
  assert.ok(!verifyDeviceSig(r.card, initTranscript(nI, nR, onion('b'), onion('a')), sig));
});
