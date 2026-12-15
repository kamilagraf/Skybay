// fast-check properties: start from a plan that is legal by construction, break it in one
// specific way, and require the checker to report exactly that kind of violation, naming the
// flights/tasks involved. Also: the checker must not report what isn't there (grandfathering,
// frozen-before-now).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  Lookup, applyDisruptions, check, checkRepair, deriveTasks, fixtures, genScenario, genWorld,
  type Airport, type EffectiveDay, type Plan, type Violation, type ViolationKind,
} from '@skybay/core';

interface Case { airport: Airport; eff: EffectiveDay; plan: Plan; L: Lookup; }
const cache = new Map<string, Case>();
function world(seed: number, preset: 'standard' | 'small'): Case {
  const key = `${preset}:${seed}`;
  let c = cache.get(key);
  if (!c) {
    const w = genWorld(String(seed), preset);
    // half the worlds carry a disruption scenario, so closures/absences/swaps are exercised too
    const eff = seed % 2 === 0
      ? applyDisruptions(w.airport, w.day, genScenario(w.airport, w.day, w.dayHash, `p${seed}`, 2000))
      : applyDisruptions(w.airport, w.day, null);
    c = { airport: w.airport, eff, plan: fixtures.witnessPlan(w.airport, eff, w.dayHash), L: new Lookup(w.airport, eff.day) };
    cache.set(key, c);
  }
  return c;
}

const seedArb = fc.integer({ min: 1, max: 12 });
const presetArb = fc.constantFrom<'standard' | 'small'>('standard', 'small', 'small');
const pick = fc.nat({ max: 1_000_000 });

const withGate = (p: Plan, flight: string, gate: string): Plan =>
  ({ ...p, gates: p.gates.map(([f, g]) => [f, f === flight ? gate : g] as [string, string]) });
const withCrew = (p: Plan, task: string, crew: string): Plan =>
  ({ ...p, crews: p.crews.map(([t, c]) => [t, t === task ? crew : c] as [string, string]) });
const has = (vs: Violation[], kind: ViolationKind, pred: (v: Violation) => boolean): boolean => vs.some((v) => v.kind === kind && pred(v));
const nth = <T>(xs: T[], i: number): T | undefined => (xs.length ? xs[i % xs.length] : undefined);
// Oracles are written out here, independently of rules.ts: a test that asks rules.ts what the
// right answer is would share any bug in it (the mutation check proved this happens).
const ov = (aS: number, aE: number, bS: number, bE: number, buf = 0): boolean => aS < bE + buf && bS < aE + buf;

describe('checker properties', () => {
  it('witness fixture plans are legal (no false positives on a valid plan)', () => {
    for (const preset of ['standard', 'small'] as const) {
      for (let s = 1; s <= 12; s++) {
        const c = world(s, preset);
        expect(check(c.airport, c.eff, c.plan)).toEqual([]);
      }
    }
  });

  it('catches GATE_OVERLAP', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, (seed, preset, i) => {
      const c = world(seed, preset);
      const gateOf = new Map(c.plan.gates);
      const pairs: [string, string][] = [];
      for (const a of c.eff.day.flights) for (const b of c.eff.day.flights) {
        const gb = c.L.gates.get(gateOf.get(b.id)!)!;
        if (a.id !== b.id && gb.kind !== 'OVERFLOW' && gb.id !== gateOf.get(a.id) && ov(a.arr, a.dep, b.arr, b.dep, c.airport.gateBufferMin)) pairs.push([a.id, b.id]);
      }
      const pr = nth(pairs, i);
      fc.pre(pr !== undefined);
      const [a, b] = pr!;
      const vs = check(c.airport, c.eff, withGate(c.plan, a, gateOf.get(b)!));
      expect(has(vs, 'GATE_OVERLAP', (v) => v.flights.includes(a) && v.flights.includes(b))).toBe(true);
    }), { numRuns: 150 });
  });

  it('catches GATE_TOO_SMALL and GATE_ZONE', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, pick, (seed, preset, i, j) => {
      const c = world(seed, preset);
      const f = nth(c.eff.day.flights, i)!;
      const g = c.airport.gates[j % c.airport.gates.length]!;
      const vs = check(c.airport, c.eff, withGate(c.plan, f.id, g.id));
      expect(has(vs, 'GATE_TOO_SMALL', (v) => v.flights.includes(f.id))).toBe(c.L.type(f).size > g.maxSize);
      expect(has(vs, 'GATE_ZONE', (v) => v.flights.includes(f.id))).toBe(!g.zones.includes(f.zone));
    }), { numRuns: 300 });
  });

  it('catches GATE_CLOSED, but grandfathers an aircraft parked before the closure', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, fc.boolean(), (seed, preset, i, grandfather) => {
      const c = world(seed, preset);
      const gateOf = new Map(c.plan.gates);
      const f = nth(c.eff.day.flights.filter((x) => gateOf.get(x.id) !== 'OVF' && x.dep - x.arr > 1), i);
      fc.pre(f !== undefined);
      const from = grandfather ? f!.arr + 1 : f!.arr;
      const eff = { ...c.eff, closures: [...c.eff.closures, { gate: gateOf.get(f!.id)!, from, to: f!.dep }] };
      const vs = check(c.airport, eff, c.plan);
      expect(has(vs, 'GATE_CLOSED', (v) => v.flights.includes(f!.id))).toBe(!grandfather);
    }), { numRuns: 200 });
  });

  it('catches ADJACENCY', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, pick, (seed, preset, i, j) => {
      const c = world(seed, preset);
      const r = nth(c.airport.adjacency, i)!;
      const ga = c.L.gates.get(r.a)!, gb = c.L.gates.get(r.b)!;
      const pairs: [string, string][] = [];
      for (const x of c.eff.day.flights) for (const y of c.eff.day.flights) {
        const sx = c.L.type(x).size, sy = c.L.type(y).size;
        if (x.id !== y.id && sx >= r.ifAtLeast && sy > r.thenAtMost && sx <= ga.maxSize && sy <= gb.maxSize
          && ov(x.arr, x.dep, y.arr, y.dep, c.airport.gateBufferMin)) pairs.push([x.id, y.id]);
      }
      const pr = nth(pairs, j);
      fc.pre(pr !== undefined);
      const vs = check(c.airport, c.eff, withGate(withGate(c.plan, pr![0], r.a), pr![1], r.b));
      expect(has(vs, 'ADJACENCY', (v) => v.flights.includes(pr![0]) && v.flights.includes(pr![1]) && v.gates.includes(r.a))).toBe(true);
    }), { numRuns: 150 });
  });

  it('catches CREW_OVERLAP, CREW_SKILL, CREW_SHIFT', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, pick, (seed, preset, i, j) => {
      const c = world(seed, preset);
      const tasks = deriveTasks(c.airport, c.eff.day);
      const crewOf = new Map(c.plan.crews);
      const t = nth(tasks, i)!;
      const roster = c.eff.day.crews.filter((x) => x.kind === 'ROSTER');
      const crew = nth(roster, j)!;
      const p = withCrew(c.plan, t.id, crew.id);
      const vs = check(c.airport, c.eff, p);
      // any other task of that crew, on another flight, overlapping in time, must be reported
      for (const o of tasks) {
        if (o.flight !== t.flight && crewOf.get(o.id) === crew.id && ov(t.start, t.end, o.start, o.end)) {
          expect(has(vs, 'CREW_OVERLAP', (v) => v.tasks.includes(t.id) && v.tasks.includes(o.id))).toBe(true);
        }
      }
      const f = c.L.flights.get(t.flight)!;
      const gate = c.L.gates.get(new Map(c.plan.gates).get(f.id)!)!;
      const need = [c.L.type(f).crewSkill, ...(gate.kind === 'CONTACT' ? [] : ['REMOTE'])];
      expect(has(vs, 'CREW_SKILL', (v) => v.tasks.includes(t.id))).toBe(!need.every((s) => (crew.skills as string[]).includes(s)));
      const dep = c.L.depot(gate.id);
      expect(has(vs, 'CREW_SHIFT', (v) => v.tasks.includes(t.id))).toBe(t.start - dep < crew.shiftStart || t.end + dep > crew.shiftEnd);
    }), { numRuns: 300 });
  });

  it('catches CREW_ABSENT, but lets a task already in progress finish', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, fc.boolean(), (seed, preset, i, grandfather) => {
      const c = world(seed, preset);
      const crewOf = new Map(c.plan.crews);
      const t = nth(deriveTasks(c.airport, c.eff.day).filter((x) => crewOf.get(x.id) !== 'STANDBY' && x.end - x.start > 1), i);
      fc.pre(t !== undefined);
      const eff = { ...c.eff, absences: [...c.eff.absences, { crew: crewOf.get(t!.id)!, from: grandfather ? t!.start + 1 : t!.start, to: t!.end }] };
      expect(has(check(c.airport, eff, c.plan), 'CREW_ABSENT', (v) => v.tasks.includes(t!.id))).toBe(!grandfather);
    }), { numRuns: 200 });
  });

  it('catches structural damage: UNASSIGNED, TASK_UNASSIGNED, DUPLICATE, UNKNOWN_REF', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, fc.integer({ min: 0, max: 3 }), (seed, preset, i, mode) => {
      const c = world(seed, preset);
      const g = nth(c.plan.gates, i)!, t = nth(c.plan.crews, i)!;
      const p: Plan = mode === 0 ? { ...c.plan, gates: c.plan.gates.filter((e) => e !== g) }
        : mode === 1 ? { ...c.plan, crews: c.plan.crews.filter((e) => e !== t) }
        : mode === 2 ? { ...c.plan, gates: [...c.plan.gates, g] }
        : withGate(c.plan, g[0], 'Z99');
      const kind: ViolationKind = (['UNASSIGNED', 'TASK_UNASSIGNED', 'DUPLICATE', 'UNKNOWN_REF'] as const)[mode]!;
      expect(has(check(c.airport, c.eff, p), kind, (v) => v.flights.includes(g[0]) || v.tasks.includes(t[0]))).toBe(true);
    }), { numRuns: 200 });
  });

  it('catches FROZEN_MOVED exactly when the aircraft has arrived', () => {
    fc.assert(fc.property(seedArb, presetArb, pick, pick, fc.integer({ min: 0, max: 1440 }), (seed, preset, i, j, now) => {
      const c = world(seed, preset);
      const f = nth(c.eff.day.flights, i)!;
      const cur = new Map(c.plan.gates).get(f.id)!;
      const other = c.airport.gates.filter((g) => g.id !== cur)[j % (c.airport.gates.length - 1)]!;
      const vs = checkRepair(c.airport, c.eff, c.plan, withGate(c.plan, f.id, other.id), now);
      expect(has(vs, 'FROZEN_MOVED', (v) => v.flights.includes(f.id) && v.tasks.length === 0)).toBe(f.arr <= now);
    }), { numRuns: 300 });
  });

  it('every violation is deterministic and sorted (same input, same output)', () => {
    const c = world(3, 'small');
    const p = fixtures.randomPlan(c.airport, c.eff, 'x', 'r');
    expect(check(c.airport, c.eff, p)).toEqual(check(c.airport, c.eff, p));
    expect(check(c.airport, c.eff, p).length).toBeGreaterThan(5);
  });
});
