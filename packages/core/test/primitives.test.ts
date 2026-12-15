import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CanonicalError, Rng, canonicalize, hashOf, hhmm, idiv, idivCeil, sha256Bytes, sha256Hex, stream, toHex } from '@skybay/core';

describe('sha256', () => {
  it('matches FIPS 180-4 known answers', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))
      .toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    expect(sha256Hex('a'.repeat(1_000_000))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('agrees with node:crypto on random inputs of every padding length', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
      expect(toHex(sha256Bytes(bytes))).toBe(createHash('sha256').update(bytes).digest('hex'));
    }), { numRuns: 500 });
  });
});

describe('canonical serialization', () => {
  it('sorts keys by code unit and is independent of insertion order', () => {
    expect(canonicalize({ b: 1, a: [2, { d: null, c: 'x' }], B: true })).toBe('{"B":true,"a":[2,{"c":"x","d":null}],"b":1}');
    fc.assert(fc.property(fc.dictionary(fc.string(), fc.integer()), (d) => {
      const reversed = Object.fromEntries(Object.entries(d).reverse());
      expect(hashOf(reversed)).toBe(hashOf(d));
    }));
  });

  it('rejects anything that is not an exact integer/plain value', () => {
    for (const bad of [0.5, -0, NaN, Infinity, 2 ** 53, undefined, new Map(), new Date(0), () => 1]) {
      expect(() => canonicalize({ x: bad })).toThrow(CanonicalError);
    }
  });

  it('round-trips through JSON.parse with the same hash', () => {
    fc.assert(fc.property(fc.jsonValue().filter((v) => { try { canonicalize(v); return true; } catch { return false; } }), (v) => {
      expect(hashOf(JSON.parse(canonicalize(v)))).toBe(hashOf(v));
    }));
  });
});

describe('xoshiro128** PRNG', () => {
  it('matches known answers (reference values from an independent Python implementation)', () => {
    const r = new Rng(1, 2, 3, 4);
    expect(Array.from({ length: 10 }, () => r.u32())).toEqual(
      [11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849, 3729100597, 4258142804]);
    const r2 = new Rng(0x9e3779b9, 0x243f6a88, 0xb7e15162, 0xdeadbeef);
    expect(Array.from({ length: 5 }, () => r2.u32())).toEqual([2463954730, 5524658, 74256371, 1905451993, 3123413897]);
  });

  it('below() rejection sampling matches known answers (n = 2^31+1 rejects about half the draws)', () => {
    const r = new Rng(1, 2, 3, 4);
    expect(Array.from({ length: 12 }, () => r.below(2 ** 31 + 1))).toEqual(
      [11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 337829053, 2142557243, 2006103318, 1001584594, 539482314]);
    const r2 = new Rng(1, 2, 3, 4);
    expect(Array.from({ length: 12 }, () => r2.below(1000))).toEqual([520, 0, 40, 200, 883, 492, 34, 849, 597, 804, 53, 243]);
  });

  it('streams are keyed by identity: SHA-256 seeding known answer', () => {
    const r = stream('42', 'flight', 'F0001');
    expect(Array.from({ length: 5 }, () => r.u32())).toEqual([797930821, 1852942480, 1318695994, 1948927892, 3563437110]);
  });

  it('streams with different paths differ, path parts are not concatenated', () => {
    expect(stream('1', 'ab', 'c').u32()).not.toBe(stream('1', 'a', 'bc').u32());
    expect(stream('1', 'x').u32()).not.toBe(stream('2', 'x').u32());
  });

  it('below/int stay in range and hit every value', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 50 }), fc.string(), (n, seed) => {
      const r = stream(seed, 'range');
      const seen = new Set<number>();
      for (let i = 0; i < n * 40; i++) {
        const x = r.below(n);
        expect(Number.isInteger(x) && x >= 0 && x < n).toBe(true);
        seen.add(x);
      }
      expect(seen.size).toBe(n);
    }), { numRuns: 100 });
  });
});

describe('integer math', () => {
  it('hhmm marks the next day', () => {
    expect([0, 75, 1439, 1440, 1800, -5].map(hhmm)).toEqual(['00:00', '01:15', '23:59', '00:00+1', '06:00+1', '-00:05']);
  });

  it('idiv/idivCeil are exact floor/ceil', () => {
    fc.assert(fc.property(fc.integer({ min: -1e9, max: 1e9 }), fc.integer({ min: 1, max: 1e6 }), (a, b) => {
      const q = idiv(a, b);
      expect(q * b <= a && a < (q + 1) * b).toBe(true);
      const c = idivCeil(a, b);
      expect(c * b >= a && a > (c - 1) * b).toBe(true);
    }));
  });
});

describe('determinism hygiene', () => {
  it('core source never uses ambient randomness or wall-clock time', () => {
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(join(import.meta.dirname, '../src'));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/Math\.random|Date\.now|new Date\(|performance\.now|localeCompare/);
    }
  });
});
