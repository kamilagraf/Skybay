// Disruption scenario generator. Decisions are made per entity from
// stream(seed, 'disrupt-flight' | 'disrupt-gate' | 'disrupt-crew', id), never "pick the k-th
// flight of a list", so scenarios are stable when the day grows.
import { idiv } from '../intmath.ts';
import { sortDisruptions } from '../disruptions.ts';
import type { Airport, Day, Disruption, Scenario } from '../model.ts';
import { SCHEMA } from '../model.ts';
import { stream } from '../prng.ts';

/** Base rates in permille per entity, scaled by intensity/1000. */
export const RATES = { arrDelay: 90, early: 40, depDelay: 40, swap: 12, cancel: 8, gateClosed: 30, crewAbsent: 40 };

export function genScenario(airport: Airport, day: Day, dayHash: string, seed: string, intensity = 1000): Scenario {
  const k = (rate: number): number => idiv(rate * intensity, 1000);
  const ds: Disruption[] = [];
  const size = new Map(airport.aircraftTypes.map((t) => [t.code, t.size] as const));

  for (const f of day.flights) {
    const r = stream(seed, 'disrupt-flight', f.id);
    const roll = r.below(1000);
    const th = [k(RATES.arrDelay), k(RATES.early), k(RATES.depDelay), k(RATES.swap), k(RATES.cancel)];
    let acc = 0;
    const which = th.findIndex((t) => roll < (acc += t));
    const hasArr = f.arrNo !== null && f.arr > 0;
    const before = (lo: number, hi: number): number => Math.max(0, Math.min(f.arr - 1, f.arr - r.int(lo, hi)));
    if (which === 0 && hasArr) {
      const tail = r.below(1000);
      const delta = tail < 700 ? r.int(10, 45) : tail < 950 ? r.int(46, 120) : r.int(121, 240);
      ds.push({ id: `D:ARR_DELAY:${f.id}`, at: before(15, 120), kind: 'ARR_DELAY', flight: f.id, deltaMin: delta });
    } else if (which === 1 && hasArr) {
      const at = before(40, 120);
      const delta = -r.int(5, 25);
      if (f.arr + delta > at) ds.push({ id: `D:ARR_DELAY:${f.id}`, at, kind: 'ARR_DELAY', flight: f.id, deltaMin: delta });
    } else if (which === 2 && f.depNo !== null) {
      ds.push({ id: `D:DEP_DELAY:${f.id}`, at: Math.max(0, f.dep - r.int(10, 60)), kind: 'DEP_DELAY', flight: f.id, deltaMin: r.int(10, 90) });
    } else if (which === 3 && hasArr) {
      const s = size.get(f.type)!;
      // mostly same size; sometimes an up-gauge, which is the nasty case for gates
      const pool = airport.aircraftTypes.filter((t) => t.code !== f.type && (t.size === s || t.size === s + 1));
      if (pool.length > 0) ds.push({ id: `D:AIRCRAFT_SWAP:${f.id}`, at: before(60, 240), kind: 'AIRCRAFT_SWAP', flight: f.id, newType: r.pick(pool).code });
    } else if (which === 4 && hasArr) {
      ds.push({ id: `D:CANCEL:${f.id}`, at: before(30, 180), kind: 'CANCEL', flight: f.id });
    }
  }

  for (const g of airport.gates) {
    if (g.kind === 'OVERFLOW') continue;
    const r = stream(seed, 'disrupt-gate', g.id);
    if (!r.chance(k(RATES.gateClosed))) continue;
    const from = r.int(300, 1200);
    const at = r.chance(500) ? from : Math.max(0, from - r.int(10, 120));
    ds.push({ id: `D:GATE_CLOSED:${g.id}`, at, kind: 'GATE_CLOSED', gate: g.id, from, to: from + r.int(30, 240) });
  }

  for (const c of day.crews) {
    if (c.kind === 'STANDBY') continue;
    const r = stream(seed, 'disrupt-crew', c.id);
    if (!r.chance(k(RATES.crewAbsent))) continue;
    const from = r.chance(600) ? c.shiftStart : c.shiftStart + r.int(60, c.shiftEnd - c.shiftStart - 60);
    ds.push({ id: `D:CREW_ABSENT:${c.id}`, at: Math.max(0, from - r.int(0, 90)), kind: 'CREW_ABSENT', crew: c.id, from, to: c.shiftEnd });
  }

  return { schema: SCHEMA, dayHash, seed, intensity, disruptions: sortDisruptions(ds) };
}
