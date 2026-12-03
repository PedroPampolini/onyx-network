/** Distância XOR do Kademlia sobre IDs de 256 bits. */

export const xor = (a: Uint8Array, b: Uint8Array): Buffer => {
  const out = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) out[i] = a[i] ^ b[i];
  return out;
};

/** <0 se `a` está mais perto de `target` que `b`. */
export const cmpDist = (target: Uint8Array, a: Uint8Array, b: Uint8Array): number => Buffer.compare(xor(target, a), xor(target, b));

/** Índice do k-bucket: quantidade de bits iniciais em comum (0..255; 256 = o próprio ID). */
export function bucketIndex(self: Uint8Array, id: Uint8Array): number {
  for (let i = 0; i < 32; i++) {
    const d = self[i] ^ id[i];
    if (d) return i * 8 + Math.clz32(d) - 24;
  }
  return 256;
}

export const isHex32 = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
