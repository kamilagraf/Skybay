// The independent checker: the one definition of a legal plan.
// Deliberately naive (all pairs, no indexes) so it is obviously correct. Every rule is a call
// into rules.ts. Output is fully sorted and deterministic.
import { cmpStr } from './canonical.ts';
import { hhmm } from './intmath.ts';
import { Lookup, deriveTasks } from './lookup.ts';
import type { AdjacencyRule, Airport, EffectiveDay, Flight, Gate, Min, Plan, Task } from './model.ts';
import {
  absenceBlocks, adjacencyConflict, closureBlocks, crewCanChain, fitsSize, gateFrozen,
  gateSharingConflict, hasSkills, overlaps, requiredSkills, taskFrozen, withinShift, zoneOk,
} from './rules.ts';

export type ViolationKind =
  | 'DUPLICATE' | 'UNKNOWN_REF' | 'UNASSIGNED' | 'TASK_UNASSIGNED'
  | 'GATE_OVERLAP' | 'GATE_TOO_SMALL' | 'GATE_ZONE' | 'GATE_CLOSED' | 'ADJACENCY'
  | 'CREW_OVERLAP' | 'CREW_SHIFT' | 'CREW_SKILL' | 'CREW_ABSENT'
  | 'FROZEN_MOVED';

export const GATE_KINDS: readonly ViolationKind[] = ['GATE_OVERLAP', 'GATE_TOO_SMALL', 'GATE_ZONE', 'GATE_CLOSED', 'ADJACENCY'];
export const CREW_KINDS: readonly ViolationKind[] = ['CREW_OVERLAP', 'CREW_SHIFT', 'CREW_SKILL', 'CREW_ABSENT'];

export interface Violation {
  kind: ViolationKind;
  flights: string[];
  gates: string[];
  crews: string[];
  tasks: string[];
  from: Min;
  to: Min;
  message: string;
}

function v(kind: ViolationKind, p: Partial<Omit<Violation, 'kind' | 'message'>>, message: string): Violation {
  return {
    kind,
    flights: [...(p.flights ?? [])].sort(cmpStr),
    gates: [...(p.gates ?? [])].sort(cmpStr),
    crews: [...(p.crews ?? [])].sort(cmpStr),
    tasks: [...(p.tasks ?? [])].sort(cmpStr),
    from: p.from ?? 0,
    to: p.to ?? 0,
    message,
  };
}

const iv = (s: Min, e: Min): string => `[${hhmm(s)},${hhmm(e)})`;
const fiv = (f: Flight): string => `${f.id} ${iv(f.arr, f.dep)}`;
const tiv = (t: Task): string => `${t.id} ${iv(t.start, t.end)}`;

export function sortViolations(vs: Violation[]): Violation[] {
  const key = (x: Violation): string[] => [x.kind, x.flights.join(','), x.gates.join(','), x.crews.join(','), x.tasks.join(',')];
  return vs.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) { const c = cmpStr(ka[i]!, kb[i]!); if (c) return c; }
    return a.from - b.from || a.to - b.to || cmpStr(a.message, b.message);
  });
}

/** Every violation of `plan` against the effective day. Empty array means the plan is legal. */
export function check(airport: Airport, eff: EffectiveDay, plan: Plan): Violation[] {
  const out: Violation[] = [];
  const L = new Lookup(airport, eff.day);
  const buffer = airport.gateBufferMin;

  // ---- gate assignments: structure
  const gateOf = new Map<string, Gate>();
  const seenF = new Set<string>();
  for (const [fid, gid] of plan.gates) {
    if (seenF.has(fid)) { out.push(v('DUPLICATE', { flights: [fid] }, `flight ${fid} assigned a gate more than once`)); continue; }
    seenF.add(fid);
    const f = L.flights.get(fid);
    const g = L.gates.get(gid);
    if (!f) { out.push(v('UNKNOWN_REF', { flights: [fid] }, `plan assigns a gate to unknown (or cancelled) flight ${fid}`)); continue; }
    if (!g) { out.push(v('UNKNOWN_REF', { flights: [fid], gates: [gid] }, `flight ${fid} assigned unknown gate ${gid}`)); continue; }
    gateOf.set(fid, g);
  }
  for (const f of eff.day.flights) {
    if (!seenF.has(f.id)) out.push(v('UNASSIGNED', { flights: [f.id], from: f.arr, to: f.dep }, `flight ${fiv(f)} has no gate`));
  }

  // ---- gate assignments: per flight
  for (const f of eff.day.flights) {
    const g = gateOf.get(f.id);
    if (!g) continue;
    const t = L.type(f);
    if (!fitsSize(t, g)) {
      out.push(v('GATE_TOO_SMALL', { flights: [f.id], gates: [g.id], from: f.arr, to: f.dep },
        `${fiv(f)} is a ${t.code} (size ${t.size}) but gate ${g.id} takes at most size ${g.maxSize}`));
    }
    if (!zoneOk(f, g)) {
      out.push(v('GATE_ZONE', { flights: [f.id], gates: [g.id], from: f.arr, to: f.dep },
        `${fiv(f)} is ${f.zone} but gate ${g.id} serves ${g.zones.join('/')}`));
    }
    for (const c of eff.closures) {
      if (c.gate === g.id && closureBlocks(c, f)) {
        out.push(v('GATE_CLOSED', { flights: [f.id], gates: [g.id], from: Math.max(f.arr, c.from), to: Math.min(f.dep, c.to) },
          `${fiv(f)} uses gate ${g.id}, closed ${iv(c.from, c.to)}`));
      }
    }
  }

  // ---- gate assignments: pairs (same gate, adjacency)
  const rulesByPair = new Map<string, AdjacencyRule[]>();
  for (const r of airport.adjacency) {
    const k = `${r.a}\u0000${r.b}`;
    const list = rulesByPair.get(k) ?? [];
    list.push(r);
    rulesByPair.set(k, list);
  }
  const placed = eff.day.flights.filter((f) => gateOf.has(f.id));
  for (let i = 0; i < placed.length; i++) {
    const fi = placed[i]!, gi = gateOf.get(fi.id)!, si = L.type(fi).size;
    for (let j = i + 1; j < placed.length; j++) {
      const fj = placed[j]!, gj = gateOf.get(fj.id)!, sj = L.type(fj).size;
      if (gi.id === gj.id) {
        if (gateSharingConflict(gi, fi, fj, buffer)) {
          out.push(v('GATE_OVERLAP', { flights: [fi.id, fj.id], gates: [gi.id], from: Math.max(fi.arr, fj.arr) - buffer, to: Math.min(fi.dep, fj.dep) + buffer },
            `gate ${gi.id}: ${fiv(fi)} and ${fiv(fj)} closer than the ${buffer} min buffer`));
        }
        continue;
      }
      const check1 = (fa: Flight, ga: Gate, sa: number, fb: Flight, gb: Gate, sb: number): void => {
        for (const r of rulesByPair.get(`${ga.id}\u0000${gb.id}`) ?? []) {
          if (adjacencyConflict(r, fa, sa, fb, sb, buffer)) {
            const lim = r.thenAtMost === 0 ? 'must be empty' : `takes at most size ${r.thenAtMost}`;
            out.push(v('ADJACENCY', { flights: [fa.id, fb.id], gates: [ga.id, gb.id], from: Math.max(fa.arr, fb.arr) - buffer, to: Math.min(fa.dep, fb.dep) + buffer },
              `size ${sa} at ${ga.id} (${fiv(fa)}) means ${gb.id} ${lim}, but it holds size ${sb} (${fiv(fb)})`));
          }
        }
      };
      check1(fi, gi, si, fj, gj, sj);
      check1(fj, gj, sj, fi, gi, si);
    }
  }

  // ---- crew assignments
  const tasks = deriveTasks(airport, eff.day);
  const taskById = new Map(tasks.map((t) => [t.id, t] as const));
  const crewOf = new Map<string, string>();
  const seenT = new Set<string>();
  for (const [tid, cid] of plan.crews) {
    if (seenT.has(tid)) { out.push(v('DUPLICATE', { tasks: [tid] }, `task ${tid} assigned a crew more than once`)); continue; }
    seenT.add(tid);
    if (!taskById.has(tid)) { out.push(v('UNKNOWN_REF', { tasks: [tid] }, `plan assigns a crew to unknown (or cancelled) task ${tid}`)); continue; }
    if (!L.crews.has(cid)) { out.push(v('UNKNOWN_REF', { tasks: [tid], crews: [cid] }, `task ${tid} assigned unknown crew ${cid}`)); continue; }
    crewOf.set(tid, cid);
  }
  for (const t of tasks) {
    if (!seenT.has(t.id)) out.push(v('TASK_UNASSIGNED', { tasks: [t.id], flights: [t.flight], from: t.start, to: t.end }, `task ${tiv(t)} has no crew`));
  }

  for (const t of tasks) {
    const cid = crewOf.get(t.id);
    if (cid === undefined) continue;
    const crew = L.crews.get(cid)!;
    if (crew.kind === 'STANDBY') continue; // unlimited pool, legal everywhere
    const f = L.flights.get(t.flight)!;
    const g = gateOf.get(f.id);
    const need = requiredSkills(L.type(f), g);
    if (!hasSkills(crew, need)) {
      out.push(v('CREW_SKILL', { tasks: [t.id], flights: [f.id], crews: [cid], gates: g ? [g.id] : [], from: t.start, to: t.end },
        `crew ${cid} (${crew.skills.join(',')}) lacks ${need.filter((s) => !crew.skills.includes(s)).join(',')} for ${tiv(t)}${g ? ` at ${g.id}` : ''}`));
    }
    const depot = g ? L.depot(g.id) : 0;
    if (!withinShift(crew, t, depot)) {
      out.push(v('CREW_SHIFT', { tasks: [t.id], flights: [f.id], crews: [cid], from: t.start - depot, to: t.end + depot },
        `crew ${cid} shift ${iv(crew.shiftStart, crew.shiftEnd)} does not cover ${tiv(t)} plus ${depot} min depot travel each way`));
    }
    for (const a of eff.absences) {
      if (a.crew === cid && absenceBlocks(a, t)) {
        out.push(v('CREW_ABSENT', { tasks: [t.id], flights: [f.id], crews: [cid], from: Math.max(t.start, a.from), to: Math.min(t.end, a.to) },
          `crew ${cid} is absent ${iv(a.from, a.to)} but assigned ${tiv(t)}`));
      }
    }
  }

  for (let i = 0; i < tasks.length; i++) {
    const ti = tasks[i]!, ci = crewOf.get(ti.id);
    if (ci === undefined || ci === 'STANDBY' || L.crews.get(ci)!.kind === 'STANDBY') continue;
    for (let j = i + 1; j < tasks.length; j++) {
      const tj = tasks[j]!;
      if (crewOf.get(tj.id) !== ci) continue;
      const gi = gateOf.get(ti.flight), gj = gateOf.get(tj.flight);
      const t12 = gi && gj ? L.travel(gi.id, gj.id) : 0;
      const t21 = gi && gj ? L.travel(gj.id, gi.id) : 0;
      if (!crewCanChain(ti, tj, t12, t21)) {
        out.push(v('CREW_OVERLAP', { tasks: [ti.id, tj.id], flights: [ti.flight, tj.flight], crews: [ci], gates: gi && gj ? [gi.id, gj.id] : [], from: Math.max(ti.start, tj.start), to: Math.min(ti.end, tj.end) },
          `crew ${ci} cannot do both ${tiv(ti)}${gi ? ` at ${gi.id}` : ''} and ${tiv(tj)}${gj ? ` at ${gj.id}` : ''} (travel ${t12}/${t21} min)`));
      }
    }
  }

  return sortViolations(out);
}

/**
 * Check a repaired plan: everything check() checks, plus the frozen rules relative to the plan
 * people were following (`prev`) at time `now`.
 */
export function checkRepair(airport: Airport, eff: EffectiveDay, prev: Plan, next: Plan, now: Min): Violation[] {
  const out = check(airport, eff, next);
  const prevGate = new Map(prev.gates), nextGate = new Map(next.gates);
  for (const f of eff.day.flights) {
    if (!gateFrozen(f, now)) continue;
    const a = prevGate.get(f.id), b = nextGate.get(f.id);
    if (a !== undefined && a !== b) {
      out.push(v('FROZEN_MOVED', { flights: [f.id], gates: b === undefined ? [a] : [a, b], from: f.arr, to: now },
        `${fiv(f)} is already on stand at ${a} at ${hhmm(now)} but the repair moves it to ${b ?? '(none)'}`));
    }
  }
  const prevCrew = new Map(prev.crews), nextCrew = new Map(next.crews);
  for (const t of deriveTasks(airport, eff.day)) {
    if (!taskFrozen(t, now)) continue;
    const a = prevCrew.get(t.id), b = nextCrew.get(t.id);
    if (a !== undefined && a !== b) {
      out.push(v('FROZEN_MOVED', { tasks: [t.id], flights: [t.flight], crews: b === undefined ? [a] : [a, b], from: t.start, to: now },
        `${tiv(t)} started at ${hhmm(t.start)} with crew ${a} but the repair gives it to ${b ?? '(none)'}`));
    }
  }
  return sortViolations(out);
}

export interface PlanDiff {
  gateMoves: { flight: string; from: string | null; to: string | null }[];
  crewMoves: { task: string; from: string | null; to: string | null }[];
}

/** What changed between two plans. Entries present in only one side show null on the other. */
export function diffPlans(a: Plan, b: Plan): PlanDiff {
  const ag = new Map(a.gates), bg = new Map(b.gates), ac = new Map(a.crews), bc = new Map(b.crews);
  const fids = [...new Set([...ag.keys(), ...bg.keys()])].sort(cmpStr);
  const tids = [...new Set([...ac.keys(), ...bc.keys()])].sort(cmpStr);
  return {
    gateMoves: fids.filter((f) => ag.get(f) !== bg.get(f)).map((f) => ({ flight: f, from: ag.get(f) ?? null, to: bg.get(f) ?? null })),
    crewMoves: tids.filter((t) => ac.get(t) !== bc.get(t)).map((t) => ({ task: t, from: ac.get(t) ?? null, to: bc.get(t) ?? null })),
  };
}

export { overlaps };
