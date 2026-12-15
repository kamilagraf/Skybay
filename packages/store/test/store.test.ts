import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { applyDisruptions, fixtures, genScenario, genWorld, hashOf } from '@skybay/core';
import { StoreError, openStore } from '@skybay/store';

const dir = mkdtempSync(join(tmpdir(), 'skybay-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('SQLite store', () => {
  it('round-trips airport, day, scenario and plan with identical canonical hashes, across reopen', () => {
    const w = genWorld('42');
    const scn = genScenario(w.airport, w.day, w.dayHash, '7');
    const plan = fixtures.witnessPlan(w.airport, applyDisruptions(w.airport, w.day, scn), w.dayHash, hashOf(scn));
    const path = join(dir, 'rt.db');
    const st = openStore(path);
    const hs = {
      airport: st.put('airport', w.airport), day: st.put('day', w.day),
      scenario: st.put('scenario', scn), plan: st.put('plan', plan),
    };
    expect(hs.airport).toBe(w.airportHash);
    expect(hs.day).toBe(w.dayHash);
    st.close();

    const st2 = openStore(path);
    for (const [kind, h] of Object.entries(hs)) {
      const o = st2.get(h);
      expect(o.kind).toBe(kind);
      expect(hashOf(o.value)).toBe(h);
    }
    expect(st2.get(hs.day).value).toEqual(w.day);
    expect(st2.list('plan')).toEqual([{ hash: hs.plan, kind: 'plan' }]);
    // idempotent put
    expect(st2.put('day', w.day)).toBe(hs.day);
    st2.close();
  });

  it('resolves refs and unique prefixes, rejects ambiguous/unknown ones', () => {
    const st = openStore(join(dir, 'refs.db'));
    const h1 = st.put('plan', { a: 1 }), h2 = st.put('plan', { a: 2 });
    st.setRef('mine', h1);
    expect(st.resolve('mine')).toBe(h1);
    expect(st.resolve(h2.slice(0, 10))).toBe(h2);
    expect(() => st.resolve('nope')).toThrow(StoreError);
    expect(() => st.put('day', { a: 1 })).toThrow(StoreError); // same bytes, different kind
    st.close();
  });

  it('detects corruption on read', () => {
    const path = join(dir, 'corrupt.db');
    const st = openStore(path);
    const h = st.put('day', { x: 1 });
    st.close();
    const raw = new DatabaseSync(path);
    raw.prepare('UPDATE objects SET json = ? WHERE hash = ?').run('{"x":2}', h);
    raw.close();
    const st2 = openStore(path);
    expect(() => st2.get(h)).toThrow(/corrupt/);
    st2.close();
  });
});
