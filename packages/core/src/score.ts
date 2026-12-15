// Plan quality, in integer "passenger-minutes of inconvenience". Lower is better.
// Only meaningful for a plan the checker accepts; it is computed for any plan, skipping
// entries it cannot interpret (unknown or missing gates), so reports still work on broken plans.
import { Lookup, deriveTasks } from './lookup.ts';
import type { Airport, EffectiveDay, Min, Plan } from './model.ts';

export interface ScoreWeights {
  /** Per passenger per walking minute. The unit of the whole score. */
  walkPerPaxMin: number;
  /** Fixed cost of serving a visit at a remote stand (bus runs, stairs). */
  remoteFixed: number;
  /** Overflow apron: per passenger (replaces walk + bus) and fixed per visit. */
  overflowPerPax: number;
  overflowFixed: number;
  /** Per task served by the standby crew pool. */
  standbyPerTask: number;
  /** Connections: slack below this many minutes is "tight". */
  tightSlackMin: number;
  /** Per transfer passenger per minute of slack below tightSlackMin. */
  tightPerPaxMin: number;
  /** Per transfer passenger whose connection is infeasible (slack < 0). */
  missedPerPax: number;
  /** Repair: gate change = fixed + perPax × passengers touching the flight. */
  gateChangeFixed: number;
  gateChangePerPax: number;
  /** Repair: per task whose crew changed. */
  crewChangeFixed: number;
  /** Repair: changes within this many minutes of the affected event cost double. */
  lateChangeMin: number;
  lateChangeFactor: number;
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  walkPerPaxMin: 1,
  remoteFixed: 400,
  overflowPerPax: 40,
  overflowFixed: 20000,
  standbyPerTask: 3000,
  tightSlackMin: 15,
  tightPerPaxMin: 5,
  missedPerPax: 180,
  gateChangeFixed: 150,
  gateChangePerPax: 20,
  crewChangeFixed: 100,
  lateChangeMin: 60,
  lateChangeFactor: 2,
};

export interface ScoreTerms {
  walk: number; remote: number; overflow: number; standby: number;
  transferWalk: number; tightConnection: number; missedConnection: number;
  gateChange: number; crewChange: number;
}

export interface ScoreCounts {
  contact: number; remote: number; overflow: number; standbyTasks: number;
  connections: number; tightConnections: number; missedConnections: number;
  gateChanges: number; crewChanges: number;
}

export interface ScoreResult { total: number; terms: ScoreTerms; counts: ScoreCounts; }

export interface RepairContext { prev: Plan; now: Min; }

export function score(
  airport: Airport, eff: EffectiveDay, plan: Plan, w: ScoreWeights = DEFAULT_WEIGHTS, repair?: RepairContext,
): ScoreResult {
  const L = new Lookup(airport, eff.day);
  const terms: ScoreTerms = { walk: 0, remote: 0, overflow: 0, standby: 0, transferWalk: 0, tightConnection: 0, missedConnection: 0, gateChange: 0, crewChange: 0 };
  const counts: ScoreCounts = { contact: 0, remote: 0, overflow: 0, standbyTasks: 0, connections: 0, tightConnections: 0, missedConnections: 0, gateChanges: 0, crewChanges: 0 };
  const gateOf = new Map<string, string>();
  for (const [f, g] of plan.gates) if (L.flights.has(f) && L.gates.has(g) && !gateOf.has(f)) gateOf.set(f, g);

  for (const f of eff.day.flights) {
    const gid = gateOf.get(f.id);
    if (gid === undefined) continue;
    const g = L.gates.get(gid)!;
    if (g.kind === 'OVERFLOW') {
      counts.overflow++;
      terms.overflow += w.overflowFixed + f.pax * w.overflowPerPax;
    } else {
      terms.walk += f.pax * g.walkMin * w.walkPerPaxMin;
      if (g.kind === 'REMOTE') {
        counts.remote++;
        terms.remote += w.remoteFixed + f.pax * airport.remoteBusMin * w.walkPerPaxMin;
      } else counts.contact++;
    }
  }

  // Passengers touching each flight (local + transfer in + transfer out): used for change costs.
  const touching = new Map<string, number>();
  for (const f of eff.day.flights) touching.set(f.id, f.pax);
  for (const c of eff.day.connections) {
    counts.connections++;
    touching.set(c.from, (touching.get(c.from) ?? 0) + c.pax);
    touching.set(c.to, (touching.get(c.to) ?? 0) + c.pax);
    const ga = gateOf.get(c.from), gb = gateOf.get(c.to);
    if (ga === undefined || gb === undefined) continue;
    const walk = L.paxWalk(ga, gb);
    terms.transferWalk += c.pax * walk * w.walkPerPaxMin;
    const slack = L.flights.get(c.to)!.dep - L.flights.get(c.from)!.arr - walk - airport.mctMin;
    if (slack < 0) {
      counts.missedConnections++;
      terms.missedConnection += c.pax * w.missedPerPax;
    } else if (slack < w.tightSlackMin) {
      counts.tightConnections++;
      terms.tightConnection += c.pax * (w.tightSlackMin - slack) * w.tightPerPaxMin;
    }
  }

  const tasks = deriveTasks(airport, eff.day);
  const crewOf = new Map(plan.crews);
  for (const t of tasks) {
    const c = crewOf.get(t.id);
    if (c !== undefined && L.crews.get(c)?.kind === 'STANDBY') {
      counts.standbyTasks++;
      terms.standby += w.standbyPerTask;
    }
  }

  if (repair) {
    const { prev, now } = repair;
    const late = (event: Min): number => (event - now <= w.lateChangeMin ? w.lateChangeFactor : 1);
    const prevGate = new Map(prev.gates);
    for (const f of eff.day.flights) {
      const a = prevGate.get(f.id), b = gateOf.get(f.id);
      if (a === undefined || b === undefined || a === b) continue;
      counts.gateChanges++;
      const event = f.arr > now ? f.arr : f.dep; // next thing passengers do at this gate
      terms.gateChange += (w.gateChangeFixed + w.gateChangePerPax * touching.get(f.id)!) * late(event);
    }
    const prevCrew = new Map(prev.crews);
    for (const t of tasks) {
      const a = prevCrew.get(t.id), b = crewOf.get(t.id);
      if (a === undefined || b === undefined || a === b) continue;
      counts.crewChanges++;
      terms.crewChange += w.crewChangeFixed * late(t.start);
    }
  }

  let total = 0;
  for (const k of Object.keys(terms).sort() as (keyof ScoreTerms)[]) total += terms[k];
  return { total, terms, counts };
}
