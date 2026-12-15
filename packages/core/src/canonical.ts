// Canonical serialization: the only way state becomes bytes for hashing.
// - object keys sorted by UTF-16 code unit (plain `<`, never locale-aware comparison)
// - numbers must be safe integers; -0, NaN, Infinity and fractions throw
// - undefined, functions, Maps, Sets, class instances throw
// - array order is preserved: callers keep arrays in a defined (sorted) order
import { sha256Hex } from './sha256.ts';

export class CanonicalError extends Error {}

function enc(v: unknown, path: string): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) throw new CanonicalError(`non-integer number ${v} at ${path}`);
      if (Object.is(v, -0)) throw new CanonicalError(`-0 at ${path}`);
      return String(v);
    case 'string':
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map((x, i) => enc(x, `${path}[${i}]`)).join(',') + ']';
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        throw new CanonicalError(`non-plain object at ${path}`);
      }
      const keys = Object.keys(v).sort(cmpStr);
      const parts: string[] = [];
      for (const k of keys) parts.push(JSON.stringify(k) + ':' + enc((v as Record<string, unknown>)[k], `${path}.${k}`));
      return '{' + parts.join(',') + '}';
    }
    default:
      throw new CanonicalError(`unsupported ${typeof v} at ${path}`);
  }
}

/** Code-unit string comparison. The one string order used everywhere. */
export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const canonicalize = (v: unknown): string => enc(v, '$');

/** SHA-256 hex of the canonical serialization. */
export const hashOf = (v: unknown): string => sha256Hex(canonicalize(v));
