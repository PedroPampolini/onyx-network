// Gera ../protocol/test-vectors/v1.json: entradas FIXAS + saídas esperadas do protocolo.
// O app (Kotlin) tem um teste que precisa reproduzir os mesmos bytes/assinaturas.
// Ed25519 é determinístico, então as assinaturas são estáveis.  Uso: npm run vectors
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { cardSignedBytes, encodeCard, issueCard } from '../src/protocol/card.ts';
import { b64, publicKey, signEd25519 } from '../src/protocol/crypto.ts';
import { initTranscript, respTranscript } from '../src/protocol/handshake.ts';
import { canon } from '../src/net/canon.ts';
import { challengeBytes, nodeId, signNodeRecord } from '../src/net/nodeRecord.ts';
import { blobHash, checkRec, dhtKey, logLabel, recHash, signRec } from '../src/net/records.ts';
import { isValidName, leadingZeroBits, mineTag, normalizeName, TAG_PARAMS, TAG_SALT, tagHash, tagOf } from '../src/net/tag.ts';
import { cmpDist } from '../src/net/xor.ts';

const seed = (byte: number) => Buffer.alloc(32, byte);
const rootSeed = seed(1);
const deviceSeed = seed(2);
const onionI = 'a'.repeat(56);
const onionR = 'b'.repeat(56);
const ts = 1_700_000_000_000;

const card = issueCard(rootSeed, publicKey(deviceSeed), onionI, 'Pedro Ç ✓', ts);
const nI = b64(Buffer.alloc(32, 0x11));
const nR = b64(Buffer.alloc(32, 0x22));

const vectors = {
  description: 'Vetores do protocolo Onyx v1 — gerados por supernode/scripts/gen-vectors.ts. NÃO editar à mão.',
  seeds: { root: rootSeed.toString('hex'), device: deviceSeed.toString('hex') },
  card: {
    root: card.root,
    device: card.device,
    onion: onionI,
    name: card.name,
    ts,
    signedBytes: cardSignedBytes(card.root, card.device, onionI, card.name, ts).toString('utf8'),
    sig: card.sig,
    encoded: encodeCard(card),
  },
  handshake: {
    nonceI: nI,
    nonceR: nR,
    onionI,
    onionR,
    resp: respTranscript(nI, nR, onionR, onionI).toString('ascii'),
    init: initTranscript(nI, nR, onionR, onionI).toString('ascii'),
    respSigByDevice: b64(signEd25519(deviceSeed, respTranscript(nI, nR, onionR, onionI))),
  },
};

// ---- Rede de supernós (ADR 0020): JSON canônico, registros, registro de supernó, distância XOR.
const canonCases: unknown[] = [
  { b: 1, a: 'x', c: [true, false, null], d: { z: -5, y: 0 } },
  { text: 'aspas " barra \\ nova\nlinha\ttab\r\b\f fim' },
  { text: 'controle \u0001\u001f del\u007f acentos çãé ✓ emoji 🎉 sep  ' },
  { n: Number.MAX_SAFE_INTEGER, m: -Number.MAX_SAFE_INTEGER, e: [], o: {} },
];
const recTs = 1_700_000_000_000;
const e1 = signRec(rootSeed, 'entry', recTs, { seq: 1, prev: '', kind: 'post', text: 'Olá "rede" ✓ 🎉\nsegunda linha' });
const e2 = signRec(rootSeed, 'entry', recTs + 1, { seq: 2, prev: recHash(e1), kind: 'delete', target: recHash(e1) });
const head = signRec(rootSeed, 'head', recTs + 2, { seq: 2, hash: recHash(e2) });
const backup = signRec(rootSeed, 'backup', recTs + 3, { blob: 'obk1.AAECAwQ' });
const nodeSeed = seed(4);
const nodeRec = signNodeRecord(nodeSeed, 'c'.repeat(56), 'sn1', recTs);
const target = dhtKey(logLabel(e1.author));
const nodeKeys = [5, 6, 7, 8, 9].map((b) => b64(publicKey(seed(b))));

const net = {
  canon: canonCases.map((input) => ({ input, canon: canon(input) })),
  records: [e1, e2, head, backup].map((r) => {
    const { sig, ...base } = r;
    return { rec: r, signedBytes: 'onyx-rec-v1|' + canon(base), hash: recHash(r), canon: canon(r), sig };
  }),
  dhtKey: { label: logLabel(e1.author), hex: target.toString('hex'), backupLabel: `backup:${e1.author}`, backupHex: dhtKey(`backup:${e1.author}`).toString('hex') },
  nodeRecord: {
    rec: nodeRec,
    id: nodeId(nodeRec.key).toString('hex'),
    challenge: { nonce: 'bm9uY2Utbm9uY2Utbm9uY2Ut', bytes: challengeBytes('bm9uY2Utbm9uY2Utbm9uY2Ut', nodeRec.addr).toString('ascii'), sig: b64(signEd25519(nodeSeed, challengeBytes('bm9uY2Utbm9uY2Utbm9uY2Ut', nodeRec.addr))) },
  },
  // Ordem dos supernós por distância XOR até `target` (o mais próximo primeiro).
  closest: { target: target.toString('hex'), keys: nodeKeys, order: [...nodeKeys].sort((a, b) => cmpDist(target, nodeId(a), nodeId(b))) },
};
(vectors as Record<string, unknown>).net = net;

// ---- 5a (ADR 0021): tag por prova de trabalho, nome normalizado, perfil/nome/imagem.
const tagAuthor = e1.author;
const tagName = 'pedro_99';
const mined = await mineTag(tagAuthor, tagName);
const tagCases = await Promise.all(
  [
    [tagName, '0'],
    [tagName, '1'],
    [tagName, 'abc'],
    [tagName, mined.nonce],
    // Mesmo nonce, outro nome: outra tag (a tag é da chave E do nome).
    ['ciclano', mined.nonce],
  ].map(async ([name, nonce]) => {
    const h = await tagHash(tagAuthor, name, nonce);
    return { name, nonce, hash: h.toString('hex'), zeros: leadingZeroBits(h), tag: tagOf(h), valid: leadingZeroBits(h) >= TAG_PARAMS.difficulty };
  }),
);
const blobData = Buffer.from('imagem de teste ✓').toString('base64url');
const profileRecs = [
  signRec(rootSeed, 'profile', recTs, { name: 'pedro_99', display: 'Pedro Ç ✓', bio: 'oi\nrede', photo: blobHash(blobData), tag: mined.tag, nonce: mined.nonce }),
  signRec(rootSeed, 'name', recTs, { name: 'pedro_99', tag: mined.tag, nonce: mined.nonce, active: true }),
  signRec(rootSeed, 'blob', recTs, { mime: 'image/webp', data: blobData }),
  signRec(rootSeed, 'card', recTs, { card: encodeCard(card) }),
];
(vectors as Record<string, unknown>).profile = {
  tag: { params: TAG_PARAMS, salt: TAG_SALT.toString('hex'), author: tagAuthor, name: tagName, cases: tagCases, mined },
  names: ['  Pédro_Ç.99 ', 'ANA', 'joão', 'Zoë.x', 'ab', '.ana', 'a..b', 'ana b'].map((input) => {
    const n = normalizeName(input);
    return { input, normalized: n, valid: isValidName(n) };
  }),
  blob: { data: blobData, hash: blobHash(blobData) },
  records: profileRecs.map((r) => {
    const { sig, ...base } = r;
    return { rec: r, signedBytes: 'onyx-rec-v1|' + canon(base), hash: recHash(r), sig, dhtLabel: checkRec(r).label };
  }),
};

const out = resolve(import.meta.dirname, '../../protocol/test-vectors/v1.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n');
console.log(`vetores gravados em ${out}`);
