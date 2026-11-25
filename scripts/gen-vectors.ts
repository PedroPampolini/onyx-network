// Gera ../Onyx/protocol/test-vectors/v1.json: entradas FIXAS + saídas esperadas do protocolo.
// O app (Kotlin) tem um teste que precisa reproduzir os mesmos bytes/assinaturas.
// Ed25519 é determinístico, então as assinaturas são estáveis.  Uso: npm run vectors
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { cardSignedBytes, encodeCard, issueCard } from '../src/protocol/card.ts';
import { b64, publicKey, signEd25519 } from '../src/protocol/crypto.ts';
import { initTranscript, respTranscript } from '../src/protocol/handshake.ts';
import { certSignedBytes, encodeCert, issueCert } from '../src/registry/certificate.ts';
import { consistencyProof, inclusionProof, leafHash, rootHash } from '../src/registry/merkle.ts';
import { sthSignedBytes } from '../src/registry/registry.ts';

const seed = (byte: number) => Buffer.alloc(32, byte);
const rootSeed = seed(1);
const deviceSeed = seed(2);
const registrySeed = seed(3);
const onionI = 'a'.repeat(56);
const onionR = 'b'.repeat(56);
const ts = 1_700_000_000_000;
const registryKey = b64(publicKey(registrySeed));

const card = issueCard(rootSeed, publicKey(deviceSeed), onionI, 'Pedro Ç ✓', ts);
const nI = b64(Buffer.alloc(32, 0x11));
const nR = b64(Buffer.alloc(32, 0x22));

const cert = issueCert(registrySeed, registryKey, 'pedro_99', card.root, ts, 2);
const leavesData = ['um_', 'dois', 'tres', 'quatro', 'cinco'].map((u, i) => certSignedBytes(u, card.root, ts, i));
const leaves = leavesData.map(leafHash);
const root = b64(rootHash(leaves));

const vectors = {
  description: 'Vetores do protocolo Onyx v1 — gerados por Onyx-Backend/scripts/gen-vectors.ts. NÃO editar à mão.',
  seeds: { root: rootSeed.toString('hex'), device: deviceSeed.toString('hex'), registry: registrySeed.toString('hex') },
  card: {
    root: card.root,
    device: card.device,
    onion: onionI,
    name: card.name,
    ts,
    signedBytes: cardSignedBytes(card.root, card.device, onionI, card.name, ts).toString('utf8'),
    sig: card.sig,
    encoded: encodeCard(card),
    encodedWithUc: encodeCard({ ...card, uc: encodeCert(cert) }),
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
  usernameCert: {
    registryKey,
    u: cert.u,
    root: cert.root,
    ts,
    idx: cert.idx,
    signedBytes: certSignedBytes(cert.u, cert.root, ts, cert.idx).toString('ascii'),
    sig: cert.sig,
    encoded: encodeCert(cert),
  },
  merkle: {
    leavesSignedBytes: leavesData.map((d) => d.toString('ascii')),
    root,
    proofIndex: 2,
    proof: inclusionProof(leaves, 2).map(b64),
    // Consistência: todos os pares (m, n) com n ≤ 5, usando os prefixos das folhas acima.
    consistency: Array.from({ length: leaves.length }, (_, i) => i + 1).flatMap((n) =>
      Array.from({ length: n + 1 }, (_, m) => ({
        first: m,
        second: n,
        firstRoot: b64(rootHash(leaves.slice(0, m))),
        secondRoot: b64(rootHash(leaves.slice(0, n))),
        proof: consistencyProof(leaves.slice(0, n), m).map(b64),
      })),
    ),
  },
  sth: {
    size: leaves.length,
    root,
    ts,
    signedBytes: sthSignedBytes(leaves.length, root, ts).toString('ascii'),
    sig: b64(signEd25519(registrySeed, sthSignedBytes(leaves.length, root, ts))),
  },
};

const out = resolve('../Onyx/protocol/test-vectors/v1.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n');
console.log(`vetores gravados em ${out}`);
