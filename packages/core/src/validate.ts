// Structural invariants of a Day (not of a plan: plans are judged by check()). Generated days
// satisfy them by construction; days from elsewhere (store imports, hand-made tests) are
// validated before use. applyDisruptions preserves them (the knock-on rule keeps min turn).
import { cmpStr } from './canonical.ts';
import type { Airport, Day } from './model.ts';
import { NIGHT_END, STANDBY_CREW } from './model.ts';

export function validateDay(airport: Airport, day: Day): string[] {
  const errs: string[] = [];
  const types = new Map(airport.aircraftTypes.map((t) => [t.code, t] as const));
  const ids = new Set<string>();
  const isInt = (n: number): boolean => Number.isSafeInteger(n);
  day.flights.forEach((f, i) => {
    if (i > 0 && cmpStr(day.flights[i - 1]!.id, f.id) >= 0) errs.push(`flights not strictly sorted at ${f.id}`);
    ids.add(f.id);
    const t = types.get(f.type);
    if (!t) { errs.push(`${f.id}: unknown aircraft type ${f.type}`); return; }
    if (!isInt(f.arr) || !isInt(f.dep) || !isInt(f.pax) || f.pax < 0) errs.push(`${f.id}: non-integer or negative field`);
    if (f.arrNo === null && f.arr !== 0) errs.push(`${f.id}: on stand at day start must have arr = 0`);
    if (f.depNo === null && f.dep < NIGHT_END) errs.push(`${f.id}: night-stop must stay until ${NIGHT_END}`);
    if (f.arr < 0) errs.push(`${f.id}: arrival before day start`);
    // Every visit is at least one minimum turn long. This is what keeps crew task windows
    // inside the occupancy (and is preserved by the disruption knock-on rule).
    if (f.dep - f.arr < t.minTurnMin) errs.push(`${f.id}: on stand ${f.dep - f.arr} min, below ${t.code} minimum turn ${t.minTurnMin}`);
  });
  day.connections.forEach((c, i) => {
    const p = day.connections[i - 1];
    if (p && (cmpStr(p.from, c.from) || cmpStr(p.to, c.to)) >= 0) errs.push(`connections not strictly sorted at ${c.from}->${c.to}`);
    if (!ids.has(c.from) || !ids.has(c.to)) errs.push(`connection ${c.from}->${c.to} references an unknown flight`);
    if (c.from === c.to) errs.push(`connection ${c.from} to itself`);
  });
  day.crews.forEach((c, i) => {
    if (i > 0 && cmpStr(day.crews[i - 1]!.id, c.id) >= 0) errs.push(`crews not strictly sorted at ${c.id}`);
    if (c.shiftEnd <= c.shiftStart) errs.push(`crew ${c.id}: empty shift`);
  });
  const standby = day.crews.filter((c) => c.kind === 'STANDBY');
  if (standby.length !== 1 || standby[0]!.id !== STANDBY_CREW) errs.push(`day needs exactly one standby pool named ${STANDBY_CREW}`);
  return errs;
}
