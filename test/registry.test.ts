import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { b64, publicKey, randomBytes, unb64, verifyEd25519 } from '../src/protocol/crypto.ts';
import { certSignedBytes, decodeVerifiedCert } from '../src/registry/certificate.ts';
import { consistencyProof, inclusionProof, leafHash, rootHash, verifyConsistency, verifyInclusion } from '../src/registry/merkle.ts';
import { Registry, sthSignedBytes } from '../src/registry/registry.ts';
import { normalizeUsername, validateUsername } from '../src/registry/username.ts';

function newRegistry() {
  const seed = randomBytes(32);
  const key = b64(publicKey(seed));
  return { reg: new Registry(new DatabaseSync(':memory:'), seed, key), key };
}
const root = () => b64(randomBytes(32));

test('normalização: case-insensitive, sem @ e espaços', () => {
  assert.equal(normalizeUsername('  @Pedro_99 '), 'pedro_99');
  assert.equal(validateUsername('pedro_99'), null);
  assert.equal(validateUsername('pe'), 'formato');
  assert.equal(validateUsername('pedro.silva'), 'formato');
  assert.equal(validateUsername('pédro'), 'formato');
  assert.equal(validateUsername('a'.repeat(21)), 'formato');
  assert.equal(validateUsername('admin'), 'reservado');
  assert.equal(validateUsername('___'), 'reservado');
});

test('registro emite certificado válido e o nome fica indisponível (sem diferenciar maiúsculas)', () => {
  const { reg, key } = newRegistry();
  const r1 = root();
  assert.equal(reg.check('Pedro').available, true);
  const res = reg.register('Pedro', r1);
  const cert = decodeVerifiedCert(res.cert, key);
  assert.equal(cert.u, 'pedro');
  assert.equal(cert.root, r1);
  assert.equal(reg.check('PEDRO').available, false);
  assert.throws(() => reg.register('pedro', root()), /já está em uso/);
});

test('username é imutável: uma identidade, um nome', () => {
  const { reg } = newRegistry();
  const r1 = root();
  reg.register('lia', r1);
  assert.throws(() => reg.register('lia2', r1), /não pode ser alterado/);
});

test('certificado falso ou de outro cartório é rejeitado', () => {
  const { reg, key } = newRegistry();
  const { cert } = reg.register('marcos', root());
  const other = newRegistry();
  assert.throws(() => decodeVerifiedCert(cert, other.key), /outro cartório/);
  const j = JSON.parse(unb64(cert.slice(7)).toString());
  const forged = 'onyxu1:' + b64(Buffer.from(JSON.stringify({ ...j, u: 'outro' })));
  assert.throws(() => decodeVerifiedCert(forged, key), /assinatura/);
});

test('busca devolve certificado e o último cartão conhecido', () => {
  const { reg } = newRegistry();
  const r1 = root();
  reg.register('ana', r1);
  assert.equal(reg.lookup('ANA')?.card, null);
  assert.equal(reg.lookup('ninguem'), null);
});

test('Merkle (RFC 6962): provas de inclusão para vários tamanhos', () => {
  for (let n = 1; n <= 33; n++) {
    const leaves = Array.from({ length: n }, (_, i) => leafHash(Buffer.from(`folha ${i}`)));
    const r = rootHash(leaves);
    for (let m = 0; m < n; m++) {
      const p = inclusionProof(leaves, m);
      assert.ok(verifyInclusion(leaves[m], m, n, p, r), `n=${n} m=${m}`);
      if (n > 1) assert.ok(!verifyInclusion(leaves[(m + 1) % n], m, n, p, r), `falso positivo n=${n} m=${m}`);
    }
  }
});

test('log: cada registro tem prova de inclusão contra o tree head assinado', () => {
  const { reg, key } = newRegistry();
  const results = ['um_', 'dois', 'tres', 'quatro', 'cinco'].map((u) => reg.register(u, root()));
  const last = results.at(-1)!;
  assert.equal(last.sth.size, 5);
  assert.ok(verifyEd25519(unb64(key), sthSignedBytes(last.sth.size, last.sth.root, last.sth.ts), unb64(last.sth.sig)));
  // Todo nome antigo continua provando inclusão no log atual.
  for (const u of ['um_', 'dois', 'tres', 'quatro', 'cinco']) {
    const l = reg.lookup(u)!;
    const c = decodeVerifiedCert(l.cert, key);
    const leaf = leafHash(certSignedBytes(c.u, c.root, c.ts, c.idx));
    assert.ok(verifyInclusion(leaf, c.idx, l.sth.size, l.proof.map(unb64), unb64(l.sth.root)), u);
  }
});

test('log persiste entre reinícios', () => {
  const seed = randomBytes(32);
  const key = b64(publicKey(seed));
  const db = new DatabaseSync(':memory:');
  const a = new Registry(db, seed, key);
  a.register('persiste', root());
  const b = new Registry(db, seed, key);
  assert.equal(b.size, 1);
  assert.equal(b.treeHead().root, a.treeHead().root);
});

test('Merkle (RFC 6962): provas de consistência para todos os pares (m, n)', () => {
  const all = Array.from({ length: 40 }, (_, i) => leafHash(Buffer.from(`folha ${i}`)));
  for (let n = 1; n <= all.length; n++) {
    const leaves = all.slice(0, n);
    const rn = rootHash(leaves);
    for (let m = 0; m <= n; m++) {
      const rm = rootHash(all.slice(0, m));
      const p = consistencyProof(leaves, m);
      assert.ok(verifyConsistency(m, n, rm, rn, p), `m=${m} n=${n}`);
      // Log "reescrito": raiz antiga diferente não pode passar.
      if (m > 0 && m < n) assert.ok(!verifyConsistency(m, n, leafHash(Buffer.from('falsa')), rn, p), `falso positivo m=${m} n=${n}`);
    }
  }
});

test('cartório responde consistência entre tree heads antigos e novos', () => {
  const { reg, key } = newRegistry();
  ['aaa', 'bbb', 'ccc'].forEach((u) => reg.register(u, root()));
  const old = reg.treeHead();
  ['ddd', 'eee'].forEach((u) => reg.register(u, root()));
  const { proof, sth } = reg.consistency(old.size, reg.size);
  assert.ok(verifyEd25519(unb64(key), sthSignedBytes(sth.size, sth.root, sth.ts), unb64(sth.sig)));
  assert.ok(verifyConsistency(old.size, sth.size, unb64(old.root), unb64(sth.root), proof.map(unb64)));
  assert.throws(() => reg.consistency(4, 3), /inválido/);
  assert.throws(() => reg.consistency(1, 99), /inválido/);
});
