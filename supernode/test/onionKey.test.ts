import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { onionAddress, writeOnionKey } from '../src/onionKey.ts';
import { publicKey, randomBytes } from '../src/protocol/crypto.ts';

test('endereço .onion v3: vetor do próprio Tor (test_hs_common.c, test_build_address)', () => {
  const pub = Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex');
  assert.equal(onionAddress(pub), '25njqamcweflpvkl73j4szahhihoc4xt3ktcgjnpaingr5yhkenl5sid');
});

test('writeOnionKey grava os 3 arquivos no formato do Tor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onyx-hs-'));
  try {
    const seed = randomBytes(32);
    const addr = writeOnionKey(dir, seed);
    assert.match(addr, /^[a-z2-7]{56}$/);
    assert.equal(readFileSync(join(dir, 'hostname'), 'utf8'), `${addr}.onion\n`);

    const sec = readFileSync(join(dir, 'hs_ed25519_secret_key'));
    assert.equal(sec.length, 96);
    assert.equal(sec.subarray(0, 32).toString('latin1'), '== ed25519v1-secret: type0 ==\0\0\0');
    assert.equal(sec[32] & 7, 0, 'escalar clampado (múltiplo de 8)');
    assert.equal(sec[63] & 0xc0, 0x40, 'escalar clampado (bit 254 ligado, 255 desligado)');

    const pub = readFileSync(join(dir, 'hs_ed25519_public_key'));
    assert.equal(pub.subarray(0, 32).toString('latin1'), '== ed25519v1-public: type0 ==\0\0\0');
    assert.deepEqual(pub.subarray(32), publicKey(seed));
    assert.equal(onionAddress(pub.subarray(32)), addr);
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'hs_ed25519_secret_key')).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
