// The Skybay data model. Every number is an integer. Every array that is part of a
// hashed object is kept in a defined order (usually sorted by id, code-unit order).

/** Integer minutes from 00:00 of the operating day. May exceed 1440 for late departures. */
export type Min = number;
export type GateId = string;
export type FlightId = string;
export type CrewId = string;
/** `${FlightId}/ARR` or `${FlightId}/DEP`. Stable under every disruption. */
export type TaskId = string;

/** 1 regional (E175), 2 narrow (A320/737), 3 wide (787/A330/777), 4 super (A380). */
export type SizeClass = 1 | 2 | 3 | 4;
export type Zone = 'DOM' | 'INTL';
export type Skill = 'NARROW' | 'WIDE' | 'SUPER' | 'REMOTE';
export type GateKind = 'CONTACT' | 'REMOTE' | 'OVERFLOW';

export const DAY_END: Min = 1440;
/**
 * A night-stop occupies its stand until NIGHT_END (06:00 next day), past any same-day departure,
 * so a departure delayed beyond midnight still conflicts with a night-stop on the same stand.
 */
export const NIGHT_END: Min = 1800;
export const SCHEMA = 1;
export const STANDBY_CREW: CrewId = 'STANDBY';
export const OVERFLOW_GATE: GateId = 'OVF';

export interface AircraftType {
  code: string;
  size: SizeClass;
  seats: number;
  /** Minimum time on the gate between arrival and departure. */
  minTurnMin: Min;
  /** Crew work window after arrival: [arr, arr + arrSvcMin). */
  arrSvcMin: Min;
  /** Crew work window before departure: [dep - depSvcMin, dep). */
  depSvcMin: Min;
  /** Handling certification the crew needs for this aircraft. */
  crewSkill: Skill;
}

export interface Gate {
  id: GateId;
  kind: GateKind;
  maxSize: SizeClass;
  zones: Zone[];
  terminal: string;
  pier: string;
  /** Metres on an integer grid; generator input for the distance tables, kept for display. */
  x: number;
  y: number;
  /** Passenger walking minutes from central security / arrivals hall (remote: to the bus lounge). */
  walkMin: Min;
}

/**
 * While gate `a` holds an aircraft of size >= ifAtLeast, gate `b` may only hold aircraft of
 * size <= thenAtMost (0 = nothing at all), for overlapping occupancy (gate buffer included).
 * The condition is symmetric in effect, so one rule per physical constraint is enough.
 * Covers MARS stands (parent vs sub-stands) and wingspan limits next to wide gates.
 */
export interface AdjacencyRule {
  a: GateId;
  b: GateId;
  ifAtLeast: SizeClass;
  thenAtMost: SizeClass | 0;
}

export interface Airport {
  schema: number;
  id: string;
  aircraftTypes: AircraftType[]; // sorted by code
  gates: Gate[]; // sorted by id; index in this array indexes the matrices below
  adjacency: AdjacencyRule[]; // sorted by (a, b)
  /** Minimum gap between consecutive occupants of one gate, also applied to adjacency rules. */
  gateBufferMin: Min;
  /** Passenger transfer minutes gate->gate (includes bus time where a remote stand is involved). */
  paxWalk: number[][];
  /** Crew driving minutes gate->gate. */
  crewTravel: number[][];
  /** Crew driving minutes depot->gate (and gate->depot). */
  crewDepot: number[];
  /** Minimum connection time on top of walking. */
  mctMin: Min;
  /** Extra passenger minutes for bussing to/from a remote stand. */
  remoteBusMin: Min;
}

export interface Flight {
  id: FlightId;
  /** null: aircraft is on stand at the start of the day (originating), arr = 0. */
  arrNo: string | null;
  /** null: night-stop, the aircraft stays until NIGHT_END. */
  depNo: string | null;
  /** Gate occupancy is the half-open interval [arr, dep). */
  arr: Min;
  dep: Min;
  type: string;
  zone: Zone;
  /** Local (non-transfer) passengers walking between the gate and the terminal core, both directions. */
  pax: number;
}

/** Transfer passengers from the arrival of `from` to the departure of `to`. */
export interface Connection {
  from: FlightId;
  to: FlightId;
  pax: number;
}

export interface Crew {
  id: CrewId;
  /** STANDBY is a single unlimited pool: legal everywhere, very expensive. */
  kind: 'ROSTER' | 'STANDBY';
  shiftStart: Min;
  shiftEnd: Min;
  skills: Skill[]; // sorted
}

export interface Day {
  schema: number;
  airportHash: string;
  seed: string;
  params: DayParams;
  flights: Flight[]; // sorted by id
  connections: Connection[]; // sorted by (from, to)
  crews: Crew[]; // sorted by id, STANDBY included
}

export interface DayParams {
  flights: number;
  crews: number;
}

export interface Task {
  id: TaskId;
  flight: FlightId;
  phase: 'ARR' | 'DEP';
  start: Min;
  end: Min;
}

export interface Plan {
  schema: number;
  dayHash: string;
  scenarioHash: string | null;
  /**
   * The information the plan was made with: disruptions known at or before this minute
   * (null = all of the scenario, or no scenario). Checking defaults to the same view.
   */
  asOf: Min | null;
  /** [flight, gate], sorted by flight id. */
  gates: [FlightId, GateId][];
  /** [task, crew], sorted by task id. */
  crews: [TaskId, CrewId][];
}

// ---- disruptions --------------------------------------------------------------------
// Each disruption becomes known at `at` (the repair's "now").

export type DisruptionBody =
  /** Arrival moves by deltaMin (>0 late, <0 early). Departure follows by the knock-on rule. */
  | { kind: 'ARR_DELAY'; flight: FlightId; deltaMin: Min }
  /** Departure held (e.g. ATC slot): the aircraft keeps its gate longer. deltaMin > 0. */
  | { kind: 'DEP_DELAY'; flight: FlightId; deltaMin: Min }
  /** Gate unusable during [from, to). Requires from >= at. */
  | { kind: 'GATE_CLOSED'; gate: GateId; from: Min; to: Min }
  /** Crew unavailable during [from, to). Requires from >= at. */
  | { kind: 'CREW_ABSENT'; crew: CrewId; from: Min; to: Min }
  /** Different aircraft type operates the flight: size, seats and turn time change. */
  | { kind: 'AIRCRAFT_SWAP'; flight: FlightId; newType: string }
  | { kind: 'CANCEL'; flight: FlightId };

export type Disruption = { id: string; at: Min } & DisruptionBody;

export interface Scenario {
  schema: number;
  dayHash: string;
  seed: string;
  intensity: number; // permille scale of the default rates
  disruptions: Disruption[]; // sorted by (at, id)
}

export interface Closure { gate: GateId; from: Min; to: Min; }
export interface Absence { crew: CrewId; from: Min; to: Min; }

/** A day as it actually is after applying the disruptions known so far. */
export interface EffectiveDay {
  day: Day; // flights/connections after delays, swaps and cancellations
  closures: Closure[]; // sorted by (gate, from, to)
  absences: Absence[]; // sorted by (crew, from, to)
}
