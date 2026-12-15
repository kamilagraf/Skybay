// TEST FIXTURES, NOT PLANNERS. These build plans so the checker and the CLI have something to
// check before any planner exists:
//   witnessPlan: a crude first-fit that is legal by construction (it only uses GateBook/CrewBook,
//                which call rules.ts). It is not optimized and must never be used as a baseline.
//   randomPlan / perturbPlan: deliberately broken plans for property tests.
import { cmpStr } from './canonical.ts';
import { CrewBook, GateBook } from './feasibility.ts';
import type { Airport, EffectiveDay, Plan } from './model.ts';
import { OVERFLOW_GATE, SCHEMA, STANDBY_CREW } from './model.ts';
import { stream } from './prng.ts';
import { deriveTasks } from './lookup.ts';

export function witnessPlan(airport: Airport, eff: EffectiveDay, dayHash: string, scenarioHash: string | null = null, asOf: number | null = null): Plan {
  const gb = new GateBook(airport, eff);
  const L = gb.L;
  // Big aircraft first (they have the fewest options), then by arrival, then id.
  const flights = [...eff.day.flights].sort((a, b) =>
    L.type(b).size - L.type(a).size || a.arr - b.arr || cmpStr(a.id, b.id));
  // Smallest adequate gate first, contact before remote, shorter walk, then id.
  const kindRank = { CONTACT: 0, REMOTE: 1, OVERFLOW: 2 } as const;
  const gates = airport.gates.filter((g) => g.kind !== 'OVERFLOW').sort((a, b) =>
    a.maxSize - b.maxSize || kindRank[a.kind] - kindRank[b.kind] || a.walkMin - b.walkMin || cmpStr(a.id, b.id));
  for (const f of flights) {
    const g = gates.find((g) => gb.canPlace(f.id, g.id));
    gb.place(f.id, g ? g.id : OVERFLOW_GATE);
  }
  const cb = new CrewBook(airport, eff, gb);
  const tasks = [...cb.tasks].sort((a, b) => a.start - b.start || cmpStr(a.id, b.id));
  const crews = eff.day.crews.filter((c) => c.kind === 'ROSTER').sort((a, b) =>
    a.skills.length - b.skills.length || a.shiftStart - b.shiftStart || cmpStr(a.id, b.id));
  const crewOf: [string, string][] = [];
  for (const t of tasks) {
    const c = crews.find((c) => cb.canAssign(t.id, c.id));
    const id = c ? c.id : STANDBY_CREW;
    cb.assign(t.id, id);
    crewOf.push([t.id, id]);
  }
  return {
    schema: SCHEMA, dayHash, scenarioHash, asOf,
    gates: eff.day.flights.map((f) => [f.id, gb.gateOf(f.id)!.id] as [string, string]),
    crews: crewOf.sort((a, b) => cmpStr(a[0], b[0])),
  };
}

/** Every flight on a uniformly random gate, every task on a random crew. Mostly illegal. */
export function randomPlan(airport: Airport, eff: EffectiveDay, dayHash: string, seed: string): Plan {
  const gates = airport.gates;
  const crews = eff.day.crews;
  return {
    schema: SCHEMA, dayHash, scenarioHash: null, asOf: null,
    gates: eff.day.flights.map((f) => [f.id, stream(seed, 'rp-gate', f.id).pick(gates).id] as [string, string]),
    crews: deriveTasks(airport, eff.day).map((t) => [t.id, stream(seed, 'rp-crew', t.id).pick(crews).id] as [string, string]),
  };
}

/** Reassign `k` random gate entries and `k` random crew entries. */
export function perturbPlan(airport: Airport, eff: EffectiveDay, plan: Plan, seed: string, k: number): Plan {
  const r = stream(seed, 'perturb');
  const gates = plan.gates.map((e) => [...e] as [string, string]);
  const crews = plan.crews.map((e) => [...e] as [string, string]);
  for (let i = 0; i < k; i++) {
    if (gates.length) gates[r.below(gates.length)]![1] = r.pick(airport.gates).id;
    if (crews.length) crews[r.below(crews.length)]![1] = r.pick(eff.day.crews).id;
  }
  return { ...plan, gates, crews };
}
