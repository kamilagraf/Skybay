// Day generator. Stable randomness: every flight draws only from stream(seed, 'flight', id),
// every connection from stream(seed, 'conn', from, to), every crew from stream(seed, 'crew', id).
// Nothing depends on generation order or on how many other things exist, so adding flight
// F0401 leaves F0001..F0400 (and their connections) byte-identical.
import { cmpStr } from '../canonical.ts';
import { idiv } from '../intmath.ts';
import type { Airport, Connection, Crew, Day, DayParams, Flight, Skill, Zone } from '../model.ts';
import { DAY_END, NIGHT_END, SCHEMA, STANDBY_CREW } from '../model.ts';
import { stream } from '../prng.ts';

export const DEFAULT_DAY: Record<'standard' | 'small', DayParams> = {
  standard: { flights: 400, crews: 110 },
  small: { flights: 24, crews: 8 },
};

type Cat = 'regional' | 'narrow' | 'wide' | 'super';
const CATS: Cat[] = ['regional', 'narrow', 'wide', 'super'];
const CAT_TYPES: Record<Cat, string[]> = {
  regional: ['E175'], narrow: ['A320', 'A321', 'B738'], wide: ['A333', 'B77W', 'B788'], super: ['A388'],
};
const AIRLINES = ['SB', 'NV', 'KQ', 'LX', 'PG', 'OA', 'TR', 'ZE'];

// Hourly arrival weights (index = hour). Two hub banks for short-haul; long-haul arrives in a
// dawn wave, so wide-bodies pile up mid-morning: the designed wide-gate crunch.
const ARR_SHORT = [0, 0, 0, 0, 0, 2, 6, 8, 8, 7, 6, 6, 5, 5, 6, 7, 8, 8, 8, 6, 5, 3, 1, 0];
const ARR_LONG = [0, 0, 0, 0, 1, 4, 6, 6, 4, 3, 3, 2, 3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 0, 0];
const ORIG_DEP_SHORT = [0, 0, 0, 0, 0, 4, 9, 7, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const ORIG_DEP_LONG = [0, 0, 0, 0, 0, 0, 0, 0, 2, 4, 5, 4, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const NIGHT_ARR = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3, 4, 4, 3];

// Quasi-random stratification (R2 / Kronecker sequence, Roberts 2018) on 32-bit integers.
// Flight n gets the point (frac(o1 + n·a1), frac(o2 + n·a2)), with offsets from the seed. It still
// depends only on (seed, n), so stability under additions holds, but the hourly counts and
// the size mix no longer clump by chance: peak demand varies far less between seeds.
const R2_A1 = 3242174889; // 0.7548776662… × 2^32
const R2_A2 = 2447445413; // 0.5698402909… × 2^32
function r2(seed: string, n: number): [number, number] {
  const o = stream(seed, 'r2-offset');
  const o1 = o.u32(), o2 = o.u32();
  return [(o1 + Math.imul(n, R2_A1)) >>> 0, (o2 + Math.imul(n, R2_A2)) >>> 0];
}

/** Weighted choice driven by a uniform 32-bit value u (exact integer arithmetic). */
export function quantilePick(weights: readonly number[], u: number): number {
  let total = 0;
  for (const w of weights) total += w;
  const target = u * total; // < 2^53
  let cum = 0;
  for (let i = 0; i < weights.length; i++) {
    cum += weights[i]!;
    if (target < cum * 0x100000000) return i;
  }
  throw new Error('unreachable');
}

function catOf(airport: Airport, u: number): Cat {
  const allowed = new Set(airport.aircraftTypes.map((t) => t.code));
  const w = [175, 727, 90, 8].map((x, i) => (CAT_TYPES[CATS[i]!].some((c) => allowed.has(c)) ? x : 0));
  return CATS[quantilePick(w, u)]!;
}

function genFlight(airport: Airport, seed: string, n: number): Flight {
  const id = flightId(n);
  const r = stream(seed, 'flight', id);
  const [u1, u2] = r2(seed, n);
  const cat = catOf(airport, u1);
  const allowed = CAT_TYPES[cat].filter((c) => airport.aircraftTypes.some((t) => t.code === c));
  const code = r.pick(allowed);
  const type = airport.aircraftTypes.find((t) => t.code === code)!;
  const long = cat === 'wide' || cat === 'super';
  const zone: Zone = cat === 'regional' ? (r.chance(850) ? 'DOM' : 'INTL') : cat === 'narrow' ? (r.chance(600) ? 'DOM' : 'INTL') : r.chance(350) ? 'DOM' : 'INTL';
  const airline = r.pick(AIRLINES);
  const num = r.int(100, 9898);
  const lf = r.int(70, 95);
  const filled = idiv(type.seats * lf, 100);
  const local = idiv(filled * r.int(55, 90), 100);
  const kindRoll = r.below(1000);
  const at = (weights: number[]): number => r.weighted(weights) * 60 + r.int(0, 59);

  let arr: number, dep: number, arrNo: string | null = `${airline}${num}`, depNo: string | null = `${airline}${num + 1}`;
  if (kindRoll < 55) {
    arr = 0; arrNo = null;
    dep = at(long ? ORIG_DEP_LONG : ORIG_DEP_SHORT);
  } else if (kindRoll < 110) {
    arr = at(NIGHT_ARR); depNo = null; dep = NIGHT_END;
  } else {
    arr = quantilePick(long ? ARR_LONG : ARR_SHORT, u2) * 60 + r.int(0, 59);
    const tr = r.below(1000);
    let extra: number;
    if (cat === 'regional') extra = r.int(5, 40);
    else if (cat === 'narrow') extra = tr < 850 ? r.int(0, 35) : tr < 970 ? r.int(50, 120) : r.int(150, 270);
    else extra = tr < 800 ? r.int(20, 90) : r.int(120, 240);
    dep = arr + type.minTurnMin + extra;
    if (dep > DAY_END - 10) { depNo = null; dep = NIGHT_END; }
  }
  const sides = (arrNo !== null ? 1 : 0) + (depNo !== null ? 1 : 0);
  return { id, arrNo, depNo, arr, dep, type: type.code, zone, pax: local * sides };
}

export const flightId = (n: number): string => `F${String(n).padStart(4, '0')}`;
export const crewId = (n: number): string => `C${String(n).padStart(3, '0')}`;

function genConnections(airport: Airport, seed: string, flights: Flight[]): Connection[] {
  const size = new Map(airport.aircraftTypes.map((t) => [t.code, t.size] as const));
  const out: Connection[] = [];
  for (const a of flights) {
    if (a.arrNo === null) continue;
    for (const b of flights) {
      if (b.depNo === null || a.id === b.id) continue;
      const window = b.dep - a.arr;
      if (window < airport.mctMin + 20 || window > 180) continue;
      const wide = size.get(a.type)! >= 3 || size.get(b.type)! >= 3;
      const r = stream(seed, 'conn', a.id, b.id);
      if (!r.chance(wide ? 45 : 18)) continue;
      out.push({ from: a.id, to: b.id, pax: wide ? r.int(4, 30) : r.int(2, 12) });
    }
  }
  return out.sort((x, y) => cmpStr(x.from, y.from) || cmpStr(x.to, y.to));
}

const SHIFT_START = [0, 0, 0, 0, 3, 8, 7, 5, 3, 3, 3, 3, 3, 4, 6, 6, 4, 2, 0, 0, 0, 0, 0, 0];

function genCrew(seed: string, n: number): Crew {
  const id = crewId(n);
  const r = stream(seed, 'crew', id);
  const start = r.weighted(SHIFT_START) * 60 + 15 * r.below(4);
  const len = r.chance(600) ? 510 : 600;
  const skills: Skill[] = ['NARROW'];
  if (r.chance(400)) { skills.push('WIDE'); if (r.chance(350)) skills.push('SUPER'); }
  if (r.chance(500)) skills.push('REMOTE');
  return { id, kind: 'ROSTER', shiftStart: start, shiftEnd: start + len, skills: skills.sort(cmpStr) };
}

export function genDay(airport: Airport, airportHash: string, seed: string, params: DayParams): Day {
  const flights: Flight[] = [];
  for (let n = 1; n <= params.flights; n++) flights.push(genFlight(airport, seed, n));
  const crews: Crew[] = [];
  for (let n = 1; n <= params.crews; n++) crews.push(genCrew(seed, n));
  crews.push({ id: STANDBY_CREW, kind: 'STANDBY', shiftStart: 0, shiftEnd: 2 * DAY_END, skills: ['NARROW', 'REMOTE', 'SUPER', 'WIDE'] });
  return {
    schema: SCHEMA,
    airportHash,
    seed,
    params: { ...params },
    flights,
    connections: genConnections(airport, seed, flights),
    crews: crews.sort((a, b) => cmpStr(a.id, b.id)),
  };
}
