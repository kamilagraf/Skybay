// Fast, incremental feasibility for planners. Answers "may flight f go to gate g given what is
// already placed?" and "may crew c take task t?" in roughly O(occupants of the nearby gates)
// instead of re-running the checker. It contains no rules of its own: every decision is a call
// into rules.ts, and test/agreement.test.ts proves it agrees with check() on random plans.
import { Lookup, deriveTasks } from './lookup.ts';
import type { AdjacencyRule, Airport, EffectiveDay, Flight, Gate, Task } from './model.ts';
import {
  absenceBlocks, adjacencyConflict, closureBlocks, crewCanChain, fitsSize, gateSharingConflict,
  hasSkills, requiredSkills, withinShift, zoneOk,
} from './rules.ts';

export class GateBook {
  readonly L: Lookup;
  private readonly occ = new Map<string, Set<string>>(); // gate -> flights
  private readonly where = new Map<string, string>(); // flight -> gate
  private readonly rulesFrom = new Map<string, AdjacencyRule[]>(); // gate -> rules where gate is a
  private readonly rulesTo = new Map<string, AdjacencyRule[]>(); // gate -> rules where gate is b

  readonly airport: Airport;
  readonly eff: EffectiveDay;

  constructor(airport: Airport, eff: EffectiveDay) {
    this.airport = airport;
    this.eff = eff;
    this.L = new Lookup(airport, eff.day);
    for (const r of airport.adjacency) {
      (this.rulesFrom.get(r.a) ?? this.rulesFrom.set(r.a, []).get(r.a)!).push(r);
      (this.rulesTo.get(r.b) ?? this.rulesTo.set(r.b, []).get(r.b)!).push(r);
    }
  }

  gateOf(flight: string): Gate | undefined {
    const g = this.where.get(flight);
    return g === undefined ? undefined : this.L.gates.get(g);
  }

  place(flight: string, gate: string): void {
    this.remove(flight);
    this.where.set(flight, gate);
    (this.occ.get(gate) ?? this.occ.set(gate, new Set()).get(gate)!).add(flight);
  }

  remove(flight: string): void {
    const g = this.where.get(flight);
    if (g === undefined) return;
    this.occ.get(g)!.delete(flight);
    this.where.delete(flight);
  }

  private others(gate: string, except: string): Flight[] {
    const out: Flight[] = [];
    for (const id of this.occ.get(gate) ?? []) if (id !== except) out.push(this.L.flights.get(id)!);
    return out;
  }

  /** Would placing `flight` on `gate` (moving it if already placed) create a gate-rule violation involving it? */
  canPlace(flightId: string, gateId: string): boolean {
    const f = this.L.flights.get(flightId);
    const g = this.L.gates.get(gateId);
    if (!f || !g) return false;
    const t = this.L.type(f);
    if (!fitsSize(t, g) || !zoneOk(f, g)) return false;
    for (const c of this.eff.closures) if (c.gate === g.id && closureBlocks(c, f)) return false;
    const buffer = this.airport.gateBufferMin;
    for (const o of this.others(g.id, f.id)) if (gateSharingConflict(g, f, o, buffer)) return false;
    for (const r of this.rulesFrom.get(g.id) ?? []) {
      for (const o of this.others(r.b, f.id)) if (adjacencyConflict(r, f, t.size, o, this.L.type(o).size, buffer)) return false;
    }
    for (const r of this.rulesTo.get(g.id) ?? []) {
      for (const o of this.others(r.a, f.id)) if (adjacencyConflict(r, o, this.L.type(o).size, f, t.size, buffer)) return false;
    }
    return true;
  }
}

export class CrewBook {
  private readonly tasksOf = new Map<string, Set<string>>(); // crew -> tasks
  private readonly crewOfTask = new Map<string, string>();
  readonly tasks: Task[];
  readonly taskById: Map<string, Task>;

  readonly airport: Airport;
  readonly eff: EffectiveDay;
  readonly gates: GateBook;

  constructor(airport: Airport, eff: EffectiveDay, gates: GateBook) {
    this.airport = airport;
    this.eff = eff;
    this.gates = gates;
    this.tasks = deriveTasks(airport, eff.day);
    this.taskById = new Map(this.tasks.map((t) => [t.id, t] as const));
  }

  assign(task: string, crew: string): void {
    this.unassign(task);
    this.crewOfTask.set(task, crew);
    (this.tasksOf.get(crew) ?? this.tasksOf.set(crew, new Set()).get(crew)!).add(task);
  }

  unassign(task: string): void {
    const c = this.crewOfTask.get(task);
    if (c === undefined) return;
    this.tasksOf.get(c)!.delete(task);
    this.crewOfTask.delete(task);
  }

  /** Would giving `task` to `crew` create a crew-rule violation involving it (given current gates)? */
  canAssign(taskId: string, crewId: string): boolean {
    const L = this.gates.L;
    const t = this.taskById.get(taskId);
    const crew = L.crews.get(crewId);
    if (!t || !crew) return false;
    if (crew.kind === 'STANDBY') return true;
    const f = L.flights.get(t.flight)!;
    const g = this.gates.gateOf(f.id);
    if (!hasSkills(crew, requiredSkills(L.type(f), g))) return false;
    if (!withinShift(crew, t, g ? L.depot(g.id) : 0)) return false;
    for (const a of this.eff.absences) if (a.crew === crewId && absenceBlocks(a, t)) return false;
    for (const oid of this.tasksOf.get(crewId) ?? []) {
      if (oid === taskId) continue;
      const o = this.taskById.get(oid)!;
      const go = this.gates.gateOf(o.flight);
      const t12 = g && go ? L.travel(g.id, go.id) : 0;
      const t21 = g && go ? L.travel(go.id, g.id) : 0;
      if (!crewCanChain(t, o, t12, t21)) return false;
    }
    return true;
  }
}
