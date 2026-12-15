// Content-addressed persistence on node:sqlite, behind a tiny interface so it can be swapped.
// Objects are stored as their canonical JSON under their SHA-256; every read re-hashes and
// throws if the bytes no longer match, so a round trip is proven by construction.
import { DatabaseSync } from 'node:sqlite';
import { canonicalize, hashOf, sha256Hex } from '@skybay/core';

export type Kind = 'airport' | 'day' | 'scenario' | 'plan';

export interface Store {
  put(kind: Kind, value: unknown): string;
  get<T = unknown>(hash: string): { kind: Kind; value: T };
  /** Exact hash, unique hash prefix (>= 6 chars), or ref name. */
  resolve(ref: string): string;
  setRef(name: string, hash: string): void;
  list(kind?: Kind): { hash: string; kind: Kind }[];
  close(): void;
}

export class StoreError extends Error {}

export function openStore(path: string): Store {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS objects (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, json TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS refs (name TEXT PRIMARY KEY, hash TEXT NOT NULL REFERENCES objects(hash)) STRICT;
  `);
  const insert = db.prepare('INSERT OR IGNORE INTO objects (hash, kind, json) VALUES (?, ?, ?)');
  const byHash = db.prepare('SELECT kind, json FROM objects WHERE hash = ?');
  const byPrefix = db.prepare('SELECT hash FROM objects WHERE hash >= ? AND hash < ? ORDER BY hash LIMIT 2');
  const refGet = db.prepare('SELECT hash FROM refs WHERE name = ?');
  const refSet = db.prepare('INSERT INTO refs (name, hash) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET hash = excluded.hash');

  return {
    put(kind, value) {
      const json = canonicalize(value);
      const hash = sha256Hex(json);
      insert.run(hash, kind, json);
      const row = byHash.get(hash) as { kind: string } | undefined;
      if (row?.kind !== kind) throw new StoreError(`hash ${hash} already stored as ${row?.kind}`);
      return hash;
    },
    get<T>(hash: string) {
      const row = byHash.get(hash) as { kind: Kind; json: string } | undefined;
      if (!row) throw new StoreError(`no object ${hash}`);
      if (sha256Hex(row.json) !== hash) throw new StoreError(`object ${hash} is corrupt (stored bytes hash differently)`);
      const value = JSON.parse(row.json) as T;
      if (hashOf(value) !== hash) throw new StoreError(`object ${hash} does not re-canonicalize to its hash`);
      return { kind: row.kind, value };
    },
    resolve(ref) {
      const named = refGet.get(ref) as { hash: string } | undefined;
      if (named) return named.hash;
      if (/^[0-9a-f]{64}$/.test(ref)) return ref;
      if (!/^[0-9a-f]{6,63}$/.test(ref)) throw new StoreError(`unknown ref '${ref}'`);
      const rows = byPrefix.all(ref, ref + 'g') as { hash: string }[];
      if (rows.length === 0) throw new StoreError(`no object with prefix ${ref}`);
      if (rows.length > 1) throw new StoreError(`prefix ${ref} is ambiguous`);
      return rows[0]!.hash;
    },
    setRef(name, hash) {
      refSet.run(name, hash);
    },
    list(kind) {
      const rows = (kind
        ? db.prepare('SELECT hash, kind FROM objects WHERE kind = ? ORDER BY hash').all(kind)
        : db.prepare('SELECT hash, kind FROM objects ORDER BY kind, hash').all()) as { hash: string; kind: Kind }[];
      return rows.map((r) => ({ hash: r.hash, kind: r.kind }));
    },
    close() {
      db.close();
    },
  };
}
