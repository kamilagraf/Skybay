// The legality predicates. This is the ONLY place the rules of a legal plan are written.
// The naive checker (check.ts) is a plain loop over these; fast feasibility structures used by
// planners (feasibility.ts and later packages) must call these too, and a property test proves
// they agree with the checker on thousands of random plans.
import type {
  AdjacencyRule, AircraftType, Absence, Closure, Crew, Flight, Gate, Min, Skill, Task,
} from './model.ts';

/** Half-open intervals [aS, aE) and [bS, bE) come closer than `buffer` minutes. */
export function overlaps(aS: Min, aE: Min, bS: Min, bE: Min, buffer: Min = 0): boolean {
  return aS < bE + buffer && bS < aE + buffer;
}

export function fitsSize(type: AircraftType, gate: Gate): boolean {
  return type.size <= gate.maxSize;
}

export function zoneOk(flight: Flight, gate: Gate): boolean {
  return gate.zones.includes(flight.zone);
}

/**
 * A closure blocks a flight's occupancy if they overlap, UNLESS the aircraft was already on the
 * gate when the closure began (arr < from): work in progress at the moment a resource is lost is
 * completed (no towing in v1, so a parked aircraft cannot be removed). Scenario validation
 * guarantees from >= at, so such an aircraft is always frozen as well.
 */
export function closureBlocks(c: Closure, flight: Flight): boolean {
  return overlaps(flight.arr, flight.dep, c.from, c.to) && !(flight.arr < c.from);
}

/** Two flights on the same gate conflict. The overflow apron has unlimited capacity. */
export function gateSharingConflict(gate: Gate, f1: Flight, f2: Flight, buffer: Min): boolean {
  return gate.kind !== 'OVERFLOW' && overlaps(f1.arr, f1.dep, f2.arr, f2.dep, buffer);
}

/** fa is on rule.a, fb is on rule.b. */
export function adjacencyConflict(
  rule: AdjacencyRule, fa: Flight, sizeA: number, fb: Flight, sizeB: number, buffer: Min,
): boolean {
  return sizeA >= rule.ifAtLeast && sizeB > rule.thenAtMost && overlaps(fa.arr, fa.dep, fb.arr, fb.dep, buffer);
}

/** Skills a crew needs to serve this aircraft at this gate. Remote/overflow work needs REMOTE. */
export function requiredSkills(type: AircraftType, gate: Gate | undefined): Skill[] {
  const s: Skill[] = [type.crewSkill];
  if (gate && gate.kind !== 'CONTACT') s.push('REMOTE');
  return s;
}

export function hasSkills(crew: Crew, needed: readonly Skill[]): boolean {
  return crew.kind === 'STANDBY' || needed.every((s) => crew.skills.includes(s));
}

/** Crew must drive from the depot before the task and back after it, inside the shift. */
export function withinShift(crew: Crew, task: Task, depotMin: Min): boolean {
  return crew.kind === 'STANDBY' || (task.start - depotMin >= crew.shiftStart && task.end + depotMin <= crew.shiftEnd);
}

/** Same grandfathering as closures: a task already started when the absence begins is finished. */
export function absenceBlocks(a: Absence, task: Task): boolean {
  return overlaps(task.start, task.end, a.from, a.to) && !(task.start < a.from);
}

/**
 * One crew can do both tasks: same flight (a team handles its own turn, same location), or one
 * ends early enough to drive to the other.
 */
export function crewCanChain(t1: Task, t2: Task, travel12: Min, travel21: Min): boolean {
  if (t1.flight === t2.flight) return true;
  return t1.end + travel12 <= t2.start || t2.end + travel21 <= t1.start;
}

/** An aircraft that has arrived (or was on stand at day start) cannot change gate. */
export function gateFrozen(flight: Flight, now: Min): boolean {
  return flight.arr <= now;
}

/** A task that has started cannot change crew. */
export function taskFrozen(task: Task, now: Min): boolean {
  return task.start <= now;
}
