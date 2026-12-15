// Disruptions are data. applyDisruptions(airport, day, scenario, upTo) is a pure function that
// turns a planned day into the day as it actually is once the disruptions known by `upTo` have
// happened. Rules are validated while applying, in (at, id) order; invalid input throws.
import { cmpStr } from './canonical.ts';
import { idiv } from './intmath.ts';
import { Lookup } from './lookup.ts';
import type { Absence, Airport, Closure, Connection, Day, Disruption, EffectiveDay, Flight, Min, Scenario } from './model.ts';
import { NIGHT_END } from './model.ts';

export class DisruptionError extends Error {}

export function sortDisruptions(ds: Disruption[]): Disruption[] {
  return ds.sort((a, b) => a.at - b.at || cmpStr(a.id, b.id));
}

export function noDisruptions(day: Day): EffectiveDay {
  return { day, closures: [], absences: [] };
}

interface FlightState { arrDelta: number; depDelta: number; type: string; cancelled: boolean; }

/**
 * Knock-on rule: dep' = max(dep + depDelta, arr' + minTurn(type')). A night-stop keeps
 * dep = NIGHT_END unless the late arrival pushes it later. Aircraft swaps scale local pax by seats.
 */
export function applyDisruptions(airport: Airport, day: Day, scenario: Scenario | null, upTo: Min | null = null): EffectiveDay {
  if (!scenario) return noDisruptions(day);
  const L = new Lookup(airport, day);
  const st = new Map<string, FlightState>();
  for (const f of day.flights) st.set(f.id, { arrDelta: 0, depDelta: 0, type: f.type, cancelled: false });
  const closures: Closure[] = [];
  const absences: Absence[] = [];

  const cur = (f: Flight, s: FlightState): { arr: Min; dep: Min } => {
    const arr = f.arr + s.arrDelta;
    const minTurn = L.types.get(s.type)!.minTurnMin;
    const dep = f.depNo === null ? Math.max(NIGHT_END, arr + minTurn) : Math.max(f.dep + s.depDelta, arr + minTurn);
    return { arr, dep };
  };

  const ordered = sortDisruptions([...scenario.disruptions]);
  for (const d of ordered) {
    if (!Number.isSafeInteger(d.at) || d.at < 0) throw new DisruptionError(`${d.id}: bad 'at' ${d.at}`);
    if (upTo !== null && d.at > upTo) break;
    const fail = (msg: string): never => { throw new DisruptionError(`${d.id}: ${msg}`); };
    switch (d.kind) {
      case 'ARR_DELAY': case 'DEP_DELAY': case 'AIRCRAFT_SWAP': case 'CANCEL': {
        const f = L.flights.get(d.flight) ?? fail(`unknown flight ${d.flight}`);
        const s = st.get(d.flight)!;
        if (s.cancelled) fail(`flight ${d.flight} is already cancelled`);
        const now = cur(f, s);
        if (d.kind === 'DEP_DELAY') {
          if (f.depNo === null) fail(`${d.flight} has no departure today`);
          if (!(d.deltaMin > 0)) fail('DEP_DELAY must be positive');
          if (!(d.at < now.dep)) fail(`known at ${d.at}, after departure ${now.dep}`);
          s.depDelta += d.deltaMin;
          break;
        }
        if (f.arrNo === null) fail(`${d.flight} is on stand at day start; ${d.kind} needs an arrival`);
        if (!(d.at < now.arr)) fail(`known at ${d.at}, not before arrival ${now.arr}`);
        if (d.kind === 'ARR_DELAY') {
          if (d.deltaMin === 0) fail('zero delay');
          if (!(now.arr + d.deltaMin > d.at)) fail('early arrival into the past');
          s.arrDelta += d.deltaMin;
        } else if (d.kind === 'AIRCRAFT_SWAP') {
          if (!L.types.has(d.newType)) fail(`unknown aircraft type ${d.newType}`);
          s.type = d.newType;
        } else {
          s.cancelled = true;
        }
        break;
      }
      case 'GATE_CLOSED':
        if (!L.gates.has(d.gate)) fail(`unknown gate ${d.gate}`);
        if (L.gates.get(d.gate)!.kind === 'OVERFLOW') fail('the overflow apron cannot close');
        if (!(d.from >= d.at && d.to > d.from)) fail('closure needs at <= from < to');
        closures.push({ gate: d.gate, from: d.from, to: d.to });
        break;
      case 'CREW_ABSENT': {
        const c = L.crews.get(d.crew) ?? fail(`unknown crew ${d.crew}`);
        if (c.kind === 'STANDBY') fail('the standby pool cannot be absent');
        if (!(d.from >= d.at && d.to > d.from)) fail('absence needs at <= from < to');
        absences.push({ crew: d.crew, from: d.from, to: d.to });
        break;
      }
    }
  }

  const flights: Flight[] = [];
  for (const f of day.flights) {
    const s = st.get(f.id)!;
    if (s.cancelled) continue;
    const { arr, dep } = cur(f, s);
    const pax = s.type === f.type ? f.pax : idiv(f.pax * L.types.get(s.type)!.seats, L.types.get(f.type)!.seats);
    flights.push({ ...f, arr, dep, type: s.type, pax });
  }
  const alive = new Set(flights.map((f) => f.id));
  const connections: Connection[] = day.connections.filter((c) => alive.has(c.from) && alive.has(c.to));
  closures.sort((a, b) => cmpStr(a.gate, b.gate) || a.from - b.from || a.to - b.to);
  absences.sort((a, b) => cmpStr(a.crew, b.crew) || a.from - b.from || a.to - b.to);
  return { day: { ...day, flights, connections }, closures, absences };
}
