// Fast feasibility checks used by planners must agree with the independent checker.
// For thousands of random (mostly broken) plans: take one flight (or task) out, ask the fast
// structure whether it may go to gate g (crew c), and compare with what the naive checker
// reports for that flight (task) after actually putting it there.
// Any future planner-side fast check must be added to this file.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CREW_KINDS, CrewBook, GATE_KINDS, GateBook, applyDisruptions, check, deriveTasks, fixtures, genScenario, genWorld,
  type Airport, type EffectiveDay, type Plan,
} from '@skybay/core';

interface W { airport: Airport; eff: EffectiveDay; base: Plan; }
const cache = new Map<string, W>();
function world(seed: number, preset: 'standard' | 'small'): W {
  const key = `${preset}:${seed}`;
  let w = cache.get(key);
  if (!w) {
    const g = genWorld(String(seed), preset);
    const eff = applyDisruptions(g.airport, g.day, genScenario(g.airport, g.day, g.dayHash, `a${seed}`, 3000));
    w = { airport: g.airport, eff, base: fixtures.witnessPlan(g.airport, eff, g.dayHash) };
    cache.set(key, w);
  }
  return w;
}

function books(w: W, p: Plan): { gb: GateBook; cb: CrewBook } {
  const gb = new GateBook(w.airport, w.eff);
  for (const [f, g] of p.gates) gb.place(f, g);
  const cb = new CrewBook(w.airport, w.eff, gb);
  for (const [t, c] of p.crews) cb.assign(t, c);
  return { gb, cb };
}

const arb = (preset: 'standard' | 'small') => fc.record({
  seed: fc.integer({ min: 1, max: preset === 'small' ? 40 : 6 }),
  perturb: fc.integer({ min: 0, max: preset === 'small' ? 12 : 60 }),
  pseed: fc.string({ maxLength: 6 }),
  i: fc.nat(), j: fc.nat(),
});

function gateAgreement(preset: 'standard' | 'small', runs: number): void {
  const seen = { yes: 0, no: 0 };
  fc.assert(fc.property(arb(preset), ({ seed, perturb, pseed, i, j }) => {
    const w = world(seed, preset);
    const p = fixtures.perturbPlan(w.airport, w.eff, w.base, pseed, perturb);
    const f = w.eff.day.flights[i % w.eff.day.flights.length]!;
    const flight = f.id;
    // half the draws come from gates that at least fit size and zone, so "yes" answers are common
    const size = w.airport.aircraftTypes.find((t) => t.code === f.type)!.size;
    const fitting = w.airport.gates.filter((g) => g.maxSize >= size && g.zones.includes(f.zone));
    const pool = j % 2 === 0 ? fitting : w.airport.gates;
    const gate = pool[(j >> 1) % pool.length]!.id;
    const { gb } = books(w, p);
    gb.remove(flight);
    const fast = gb.canPlace(flight, gate);
    const placed = { ...p, gates: p.gates.map(([f, g]) => [f, f === flight ? gate : g] as [string, string]) };
    const slow = !check(w.airport, w.eff, placed).some((v) => GATE_KINDS.includes(v.kind) && v.flights.includes(flight));
    expect(fast).toBe(slow);
    seen[fast ? 'yes' : 'no']++;
  }), { numRuns: runs });
  // not vacuous: both outcomes must be common
  expect(Math.min(seen.yes, seen.no)).toBeGreaterThan(runs / 10);
}

function crewAgreement(preset: 'standard' | 'small', runs: number): void {
  const seen = { yes: 0, no: 0 };
  fc.assert(fc.property(arb(preset), ({ seed, perturb, pseed, i, j }) => {
    const w = world(seed, preset);
    const p = fixtures.perturbPlan(w.airport, w.eff, w.base, pseed, perturb);
    const tasks = deriveTasks(w.airport, w.eff.day);
    const task = tasks[i % tasks.length]!.id;
    const crew = w.eff.day.crews[j % w.eff.day.crews.length]!.id;
    const { cb } = books(w, p);
    cb.unassign(task);
    const fast = cb.canAssign(task, crew);
    const placed = { ...p, crews: p.crews.map(([t, c]) => [t, t === task ? crew : c] as [string, string]) };
    const slow = !check(w.airport, w.eff, placed).some((v) => CREW_KINDS.includes(v.kind) && v.tasks.includes(task));
    expect(fast).toBe(slow);
    seen[fast ? 'yes' : 'no']++;
  }), { numRuns: runs });
  expect(Math.min(seen.yes, seen.no)).toBeGreaterThan(runs / 10);
}

describe('fast feasibility agrees with the checker', () => {
  it('GateBook.canPlace on small airports (dense conflicts)', () => gateAgreement('small', 3000));
  it('GateBook.canPlace on standard airports', () => gateAgreement('standard', 300));
  it('CrewBook.canAssign on small airports', () => crewAgreement('small', 3000));
  it('CrewBook.canAssign on standard airports', () => crewAgreement('standard', 300));
});
