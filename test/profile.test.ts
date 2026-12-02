import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { blobHash, checkRec, signRec } from '../src/net/records.ts';
import { RecordStore } from '../src/net/store.ts';
import { isValidName, leadingZeroBits, mineTag, normalizeName, TAG_PARAMS, tagFor, tagHash, TagVerifier } from '../src/net/tag.ts';
import { b64, publicKey, randomBytes } from '../src/protocol/crypto.ts';
import { encodeCard, issueCard } from '../src/protocol/card.ts';

test('nome: normaliza acento e caixa, recusa o que não é válido', () => {
  assert.equal(normalizeName('  Pédro_Ç.99 '), 'pedro_c.99');
  for (const ok of ['pedro', 'ana.b', 'x_1', 'abc', 'a'.repeat(20)]) assert.ok(isValidName(ok), ok);
  for (const bad of ['ab', 'a'.repeat(21), '.ana', 'ana.', 'a..b', 'ana b', 'ana-b', 'Ana', '😀abc']) assert.ok(!isValidName(bad), bad);
});

test('tag v2: prova de trabalho com Argon2id, presa à chave E ao nome de usuário', async () => {
  const author = b64(publicKey(randomBytes(32)));
  const { nonce, tag, tries } = await mineTag(author, 'fulano');
  assert.match(tag, /^\d{6}$/);
  assert.ok(tries >= 1);
  assert.ok(leadingZeroBits(await tagHash(author, 'fulano', nonce)) >= TAG_PARAMS.difficulty);
  assert.equal(await tagFor(author, 'fulano', nonce), tag);
  // Determinística: a mesma chave e o mesmo nome chegam à mesma tag (restaurar a frase).
  assert.deepEqual(await mineTag(author, 'fulano'), { nonce, tag, tries });

  // O caso do "fulano#123123 vira ciclano#123123": a prova de "fulano" não vale para "ciclano".
  // Renomear exige uma prova nova, que dá OUTRA tag.
  assert.notEqual(await tagFor(author, 'ciclano', nonce), tag);
  const v = new TagVerifier(5);
  assert.equal(await v.check(author, 'fulano', nonce, tag), true);
  assert.equal(await v.check(author, 'ciclano', nonce, tag), false);
  // E também não serve para outra chave.
  const other = b64(publicKey(randomBytes(32)));
  assert.equal(await v.check(other, 'fulano', nonce, tag), false);

  // Limite de conferências novas por minuto (o cache não conta).
  assert.equal(await v.check(author, 'fulano', nonce, tag), true);
  await v.check(author, 'fulano', 'zz1', '123456');
  await v.check(author, 'fulano', 'zz2', '123456');
  await assert.rejects(v.check(author, 'fulano', 'zz3', '123456'), /muitas conferências/);
});

test('perfil, entrada de nome e imagem: formato e armazenamento', async () => {
  const seed = randomBytes(32);
  const author = b64(publicKey(seed));
  const { nonce, tag } = await mineTag(author, 'pedro');
  const profile = signRec(seed, 'profile', 1000, { name: 'pedro', display: 'Pedro M.', bio: 'olá\nrede', photo: '', tag, nonce });
  const info = checkRec(profile);
  assert.deepEqual(info.tagProof, { name: 'pedro', nonce, tag });
  assert.throws(() => checkRec(signRec(seed, 'profile', 1, { name: 'Pedro', display: '', bio: '', photo: '', tag, nonce })), /nome inválido/);
  assert.throws(() => checkRec(signRec(seed, 'profile', 1, { name: 'pedro', display: '', bio: 'x'.repeat(301), photo: '', tag, nonce })), /bio/);

  const store = new RecordStore(new DatabaseSync(':memory:'));
  assert.equal(store.put(info).stored, true);
  const older = signRec(seed, 'profile', 900, { name: 'pedro', display: 'antigo', bio: '', photo: '', tag, nonce });
  assert.equal(store.put(checkRec(older)).stored, false);

  const entry = checkRec(signRec(seed, 'name', 1000, { name: 'pedro', tag, nonce, active: true }));
  assert.equal(entry.slot, author);
  store.put(entry);
  assert.equal(store.names(entry.dkey.toString('hex')).length, 1);
  // Troca de nome: a entrada antiga vira inativa e some da busca.
  store.put(checkRec(signRec(seed, 'name', 2000, { name: 'pedro', tag, nonce, active: false })));
  assert.equal(store.names(entry.dkey.toString('hex')).length, 0);

  const data = Buffer.from('imagem-falsa').toString('base64url');
  const blob = checkRec(signRec(seed, 'blob', 1000, { mime: 'image/webp', data }));
  assert.equal(blob.slot, blobHash(data));
  store.put(blob);
  assert.equal(store.blob(blobHash(data))!.body.data, data);
  assert.throws(() => checkRec(signRec(seed, 'blob', 1, { mime: 'image/gif', data })), /imagem inválida/);
  assert.throws(() => checkRec(signRec(seed, 'blob', 1, { mime: 'image/webp', data: 'A'.repeat(140_001) })), /grande demais/);

  // Cartão: só o do próprio autor, e vale o mais novo (issuedAt).
  const devicePub = publicKey(randomBytes(32));
  const c1 = encodeCard(issueCard(seed, devicePub, 'a'.repeat(56), 'Pedro', 1000));
  const c2 = encodeCard(issueCard(seed, devicePub, 'b'.repeat(56), 'Pedro', 2000));
  assert.equal(store.put(checkRec(signRec(seed, 'card', 5, { card: c2 }))).stored, true);
  assert.equal(store.put(checkRec(signRec(seed, 'card', 6, { card: c1 }))).stored, false);
  assert.ok(String(store.get('card', author)!.body.card) === c2);
  const otherSeed = randomBytes(32);
  assert.throws(() => checkRec(signRec(otherSeed, 'card', 1, { card: c1 })), /outra pessoa/);
});
