// Id -> object lookups and derived tasks. Maps are used only for lookup, never iterated
// to produce output; output order always comes from the sorted arrays.
import type { AircraftType, Airport, Crew, Day, Flight, Gate, Task } from './model.ts';

export class Lookup {
  readonly gates = new Map<string, Gate>();
  readonly gateIndex = new Map<string, number>();
  readonly types = new Map<string, AircraftType>();
  readonly flights = new Map<string, Flight>();
  readonly crews = new Map<string, Crew>();

  readonly airport: Airport;
  readonly day: Day;

  constructor(airport: Airport, day: Day) {
    this.airport = airport;
    this.day = day;
    airport.gates.forEach((g, i) => { this.gates.set(g.id, g); this.gateIndex.set(g.id, i); });
    for (const t of airport.aircraftTypes) this.types.set(t.code, t);
    for (const f of day.flights) this.flights.set(f.id, f);
    for (const c of day.crews) this.crews.set(c.id, c);
  }

  type(f: Flight): AircraftType {
    const t = this.types.get(f.type);
    if (!t) throw new Error(`unknown aircraft type ${f.type} on ${f.id}`);
    return t;
  }

  idx(gateId: string): number {
    const i = this.gateIndex.get(gateId);
    if (i === undefined) throw new Error(`unknown gate ${gateId}`);
    return i;
  }

  paxWalk(a: string, b: string): number {
    return this.airport.paxWalk[this.idx(a)]![this.idx(b)]!;
  }

  travel(a: string, b: string): number {
    return this.airport.crewTravel[this.idx(a)]![this.idx(b)]!;
  }

  depot(g: string): number {
    return this.airport.crewDepot[this.idx(g)]!;
  }
}

/**
 * Crew tasks are derived, never stored, so they cannot drift from the flights.
 * ARR: [arr, arr + arrSvc) for flights that arrive today; DEP: [dep - depSvc, dep) for flights
 * that depart today. Both clipped to the occupancy. Sorted by id (F…/ARR < F…/DEP).
 */
export function deriveTasks(airport: Airport, day: Day): Task[] {
  const L = new Lookup(airport, day);
  const tasks: Task[] = [];
  for (const f of day.flights) {
    const t = L.type(f);
    if (f.arrNo !== null) {
      tasks.push({ id: `${f.id}/ARR`, flight: f.id, phase: 'ARR', start: f.arr, end: Math.min(f.arr + t.arrSvcMin, f.dep) });
    }
    if (f.depNo !== null) {
      tasks.push({ id: `${f.id}/DEP`, flight: f.id, phase: 'DEP', start: Math.max(f.dep - t.depSvcMin, f.arr), end: f.dep });
    }
  }
  return tasks; // flights are sorted by id, ARR pushed before DEP, so ids are sorted
}
