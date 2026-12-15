// xoshiro128** (Blackman & Vigna) on 32-bit integers, plus integer-only helpers.
// No floats are produced: every draw is an integer, so results are exact everywhere.
import { sha256Bytes, utf8 } from './sha256.ts';

export class Rng {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  constructor(s0: number, s1: number, s2: number, s3: number) {
    this.s0 = s0 >>> 0; this.s1 = s1 >>> 0; this.s2 = s2 >>> 0; this.s3 = s3 >>> 0;
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 1; // all-zero state is a fixed point
  }

  /** Next raw 32-bit unsigned integer. */
  u32(): number {
    const result = Math.imul(rotl(Math.imul(this.s1, 5), 7), 9) >>> 0;
    const t = this.s1 << 9;
    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = rotl(this.s3, 11);
    this.s0 >>>= 0; this.s1 >>>= 0; this.s2 >>>= 0; this.s3 >>>= 0;
    return result;
  }

  /** Uniform integer in [0, n), unbiased (rejection sampling). 1 <= n <= 2^32. */
  below(n: number): number {
    if (!Number.isSafeInteger(n) || n < 1 || n > 0x100000000) throw new RangeError(`below(${n})`);
    const limit = 0x100000000 - (0x100000000 % n);
    for (;;) {
      const u = this.u32();
      if (u < limit) return u % n;
    }
  }

  /** Uniform integer in [lo, hi] inclusive. */
  int(lo: number, hi: number): number {
    if (hi < lo) throw new RangeError(`int(${lo}, ${hi})`);
    return lo + this.below(hi - lo + 1);
  }

  /** True with probability permille/1000. */
  chance(permille: number): boolean {
    return this.below(1000) < permille;
  }

  /** Index chosen with integer weights (all >= 0, sum > 0). */
  weighted(weights: readonly number[]): number {
    let total = 0;
    for (const w of weights) total += w;
    let r = this.below(total);
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i]!;
      if (r < 0) return i;
    }
    throw new Error('unreachable');
  }

  pick<T>(xs: readonly T[]): T {
    return xs[this.below(xs.length)]!;
  }
}

const rotl = (x: number, k: number): number => (x << k) | (x >>> (32 - k));

/**
 * A PRNG whose state depends only on (seed, path): the "stable identity" of the thing
 * being generated. Generation order never matters. Path parts are joined with NUL so
 * ("ab","c") and ("a","bc") differ.
 */
export function stream(seed: string, ...path: string[]): Rng {
  const d = sha256Bytes(utf8(['skybay-v1', seed, ...path].join('\u0000')));
  const dv = new DataView(d.buffer);
  return new Rng(dv.getUint32(0), dv.getUint32(4), dv.getUint32(8), dv.getUint32(12));
}
