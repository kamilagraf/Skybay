import { describe, expect, it } from 'vitest';
import {
  applyDisruptions, canonicalize, genScenario, genWorld, hashOf, summarize, validateDay,
} from '@skybay/core';

// Golden hashes. They change only when the generator or model changes ON PURPOSE; record the
// reason in DECISIONS.md when updating them.
const GOLDEN = {
  standard42: { airport: 'ac7ca6a49543d359157f1859f4c2e0f011456c81d96bccbef0ce016c520f0d18', day: '48b1c645454e91b9d0a8a77986a1e7d8dfc0f21c7f2ea03bc1d18ac1cd96bec7' },
};

describe('day generator', () => {
  it('same seed gives byte-identical output (and matches the golden hash)', () => {
    const a = genWorld('42'), b = genWorld('42');
    expect(canonicalize(a.day)).toBe(canonicalize(b.day));
    expect(a.airportHash).toBe(GOLDEN.standard42.airport);
    expect(a.dayHash).toBe(GOLDEN.standard42.day);
  });

  it('different seeds give different days and airports', () => {
    const days = new Set<string>(), airports = new Set<string>();
    for (let s = 1; s <= 25; s++) { const w = genWorld(String(s)); days.add(w.dayHash); airports.add(w.airportHash); }
    expect(days.size).toBe(25);
    expect(airports.size).toBeGreaterThan(20); // airports vary only in details; a few collisions are allowed
  });

  it('only integers anywhere (canonicalize throws on any float)', () => {
    const w = genWorld('7');
    expect(validateDay(w.airport, w.day)).toEqual([]);
    const sm = genWorld('7', 'small');
    expect(validateDay(sm.airport, sm.day)).toEqual([]);
    expect(() => canonicalize(w.airport)).not.toThrow();
    expect(() => canonicalize(w.day)).not.toThrow();
  });

  it('adding one flight leaves every other flight, connection and crew unchanged', () => {
    for (const seed of ['1', '42', 'xyz']) {
      const a = genWorld(seed, 'standard', { flights: 400 });
      const b = genWorld(seed, 'standard', { flights: 401 });
      expect(b.day.flights.slice(0, 400)).toEqual(a.day.flights);
      expect(b.day.flights[400]!.id).toBe('F0401');
      expect(b.day.connections.filter((c) => c.from !== 'F0401' && c.to !== 'F0401')).toEqual(a.day.connections);
      expect(b.day.crews).toEqual(a.day.crews);
      expect(b.airportHash).toBe(a.airportHash);
    }
  });

  it('adding one crew leaves the flights and other crews unchanged', () => {
    const a = genWorld('5', 'standard', { crews: 110 }), b = genWorld('5', 'standard', { crews: 111 });
    expect(b.day.flights).toEqual(a.day.flights);
    expect(b.day.crews.filter((c) => c.id !== 'C111')).toEqual(a.day.crews);
  });

  it('days are hard but rarely provably need the overflow apron', () => {
    let zero = 0, wideOverContact = 0;
    const N = 60;
    for (let s = 1; s <= N; s++) {
      const w = genWorld(String(s));
      const sum = summarize(w.airport, w.day);
      if (Math.max(...sum.pressure.map((p) => p.overflowLowerBound)) === 0) zero++;
      if (sum.pressure.find((p) => p.label === 'wide+ INTL')!.minutesOverContact > 0) wideOverContact++;
      expect(sum.movements).toBeGreaterThan(700);
    }
    expect(zero / N).toBeGreaterThanOrEqual(0.85); // measured: 93% over 200 seeds
    expect(wideOverContact / N).toBeGreaterThanOrEqual(0.5); // the designed wide-body crunch is real
  });
});

describe('scenario generator', () => {
  it('is deterministic, valid, and stable when the day grows', () => {
    for (const seed of ['1', '2', '3']) {
      const w = genWorld(seed);
      const s1 = genScenario(w.airport, w.day, w.dayHash, 's' + seed);
      const s2 = genScenario(w.airport, w.day, w.dayHash, 's' + seed);
      expect(hashOf(s1)).toBe(hashOf(s2));
      expect(s1.disruptions.length).toBeGreaterThan(20);
      expect(() => applyDisruptions(w.airport, w.day, s1)).not.toThrow();
      const big = genWorld(seed, 'standard', { flights: 401 });
      const s3 = genScenario(big.airport, big.day, big.dayHash, 's' + seed);
      expect(s3.disruptions.filter((d) => !('flight' in d) || d.flight !== 'F0401')).toEqual(s1.disruptions);
    }
  });

  it('high-intensity scenarios still apply cleanly across many seeds', () => {
    for (let s = 1; s <= 30; s++) {
      const w = genWorld(String(s));
      const scn = genScenario(w.airport, w.day, w.dayHash, `x${s}`, 3000);
      expect(validateDay(w.airport, w.day)).toEqual([]);
      const eff = applyDisruptions(w.airport, w.day, scn);
      expect(validateDay(w.airport, eff.day)).toEqual([]); // knock-on preserves the invariants
    }
  });
});
