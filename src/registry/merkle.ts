import { sha256 } from '../protocol/crypto.ts';

/**
 * Árvore de Merkle do log de transparência — RFC 6962 (Certificate Transparency), seção 2.1.
 *   folha  = SHA-256(0x00 || dado)
 *   nó     = SHA-256(0x01 || esquerda || direita)
 * Implementação direta e recursiva (o log é pequeno); otimizar quando necessário.
 */
const LEAF = Buffer.from([0x00]);
const NODE = Buffer.from([0x01]);

export const leafHash = (data: Uint8Array): Buffer => sha256(LEAF, data);
export const nodeHash = (l: Uint8Array, r: Uint8Array): Buffer => sha256(NODE, l, r);

/** Maior potência de 2 estritamente menor que n (n > 1). */
function split(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** MTH(D[n]) sobre hashes de folha já calculados. Árvore vazia = SHA-256(""). */
export function rootHash(leaves: Buffer[]): Buffer {
  if (leaves.length === 0) return sha256(Buffer.alloc(0));
  if (leaves.length === 1) return leaves[0];
  const k = split(leaves.length);
  return nodeHash(rootHash(leaves.slice(0, k)), rootHash(leaves.slice(k)));
}

/** PATH(m, D[n]) — prova de inclusão da folha m. */
export function inclusionProof(leaves: Buffer[], m: number): Buffer[] {
  if (m < 0 || m >= leaves.length) throw new Error('índice fora do log');
  if (leaves.length === 1) return [];
  const k = split(leaves.length);
  if (m < k) return [...inclusionProof(leaves.slice(0, k), m), rootHash(leaves.slice(k))];
  return [...inclusionProof(leaves.slice(k), m - k), rootHash(leaves.slice(0, k))];
}

/**
 * PROOF(m, D[n]) — prova de consistência (RFC 6962 §2.1.2): o log de tamanho n é uma
 * EXTENSÃO do log de tamanho m (nada antigo foi alterado ou removido).
 */
export function consistencyProof(leaves: Buffer[], m: number): Buffer[] {
  const n = leaves.length;
  if (m < 0 || m > n) throw new Error('tamanho fora do log');
  if (m === 0 || m === n) return [];
  return subproof(m, leaves, true);
}

function subproof(m: number, d: Buffer[], b: boolean): Buffer[] {
  const n = d.length;
  if (m === n) return b ? [] : [rootHash(d)];
  const k = split(n);
  if (m <= k) return [...subproof(m, d.slice(0, k), b), rootHash(d.slice(k))];
  return [...subproof(m - k, d.slice(k), false), rootHash(d.slice(0, k))];
}

/** Verifica prova de consistência entre (first, firstRoot) e (second, secondRoot) — RFC 9162 §2.1.4.2. */
export function verifyConsistency(first: number, second: number, firstRoot: Buffer, secondRoot: Buffer, proof: Buffer[]): boolean {
  if (first < 0 || first > second) return false;
  if (first === 0) return proof.length === 0; // log vazio é prefixo de qualquer log
  if (first === second) return proof.length === 0 && firstRoot.equals(secondRoot);
  const path = (first & (first - 1)) === 0 ? [firstRoot, ...proof] : [...proof];
  if (path.length === 0) return false;
  let fn = first - 1;
  let sn = second - 1;
  while (fn & 1) {
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  let fr = path[0];
  let sr = path[0];
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if (fn & 1 || fn === sn) {
      fr = nodeHash(c, fr);
      sr = nodeHash(c, sr);
      if (!(fn & 1)) {
        while (!(fn & 1) && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      sr = nodeHash(sr, c);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && fr.equals(firstRoot) && sr.equals(secondRoot);
}

/** Verifica a prova (algoritmo do RFC 9162 §2.1.3.2). */
export function verifyInclusion(leaf: Buffer, index: number, size: number, proof: Buffer[], root: Buffer): boolean {
  if (index >= size) return false;
  let fn = index;
  let sn = size - 1;
  let r = leaf;
  for (const p of proof) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = nodeHash(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && r.equals(root);
}
