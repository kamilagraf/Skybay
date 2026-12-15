// Hand-computed tests on a 5-stand airport. If a weight or rule changes, these must be
// re-derived on paper, never just re-recorded.
import { describe, expect, it } from 'vitest';
import {
  DisruptionError, applyDisruptions, check, checkRepair, diffPlans, noDisruptions, score, validateDay,
  type Disruption, type Scenario,
} from '@skybay/core';
import { f, plan, tinyAirport, tinyDay } from './tiny.ts';

const A = tinyAirport();
// F1 100 local pax 10:00-11:00; F2 50 local pax 10:40-12:00; 10 pax connect F1 -> F2.
const F1 = f('F1', 600, 660, 100);
const F2 = f('F2', 640, 720, 50);
const conn = [{ from: 'F1', to: 'F2', pax: 10 }];
const crews: [string, string][] = [['F1/ARR', 'C1'], ['F1/DEP', 'C1'], ['F2/ARR', 'C3'], ['F2/DEP', 'C3']];
const kinds = (vs: { kind: string }[]): string[] => vs.map((v) => v.kind);

describe('score: hand-computed', () => {
  it('one remote stand', () => {
    const eff = noDisruptions(tinyDay([F1, F2], conn));
    const p = plan([['F1', 'A01'], ['F2', 'R01']], crews);
    expect(check(A, eff, p)).toEqual([]);
    const s = score(A, eff, p);
    // walk: F1 100×5 + F2 50×4 = 700
    // remote: 400 fixed + 50 pax × 12 bus min = 1000
    // transfer walk: 10 pax × paxWalk(A01,R01)=21 = 210; slack 720-600-21-25 = 74 → not tight
    expect(s.terms).toEqual({ walk: 700, remote: 1000, overflow: 0, standby: 0, transferWalk: 210, tightConnection: 0, missedConnection: 0, gateChange: 0, crewChange: 0 });
    expect(s.total).toBe(1910);
    expect(s.counts.remote).toBe(1);
  });

  it('tight threshold is exact: slack 15 is fine, slack 14 costs 1 minute', () => {
    // slack = dep - 600 - 21 - 25; dep 661 → 15, dep 660 → 14
    const at = (dep: number) => score(A, noDisruptions(tinyDay([F1, f('F2', dep - 50, dep, 50)], conn)), plan([['F1', 'A01'], ['F2', 'R01']], crews));
    expect(at(661).terms.tightConnection).toBe(0);
    expect(at(661).counts.tightConnections).toBe(0);
    expect(at(660).terms.tightConnection).toBe(10 * 1 * 5);
  });

  it('one missed connection', () => {
    const F2m = f('F2', 590, 640, 50); // departs 10:40: slack 640-600-21-25 = -6
    const eff = noDisruptions(tinyDay([F1, F2m], conn));
    const s = score(A, eff, plan([['F1', 'A01'], ['F2', 'R01']], crews));
    expect(s.terms.missedConnection).toBe(10 * 180);
    expect(s.counts.missedConnections).toBe(1);
    expect(s.total).toBe(700 + 1000 + 210 + 1800);
  });

  it('one tight connection', () => {
    const F2t = f('F2', 600, 650, 50); // slack 650-600-21-25 = 4 → 11 min short of 15
    const s = score(A, noDisruptions(tinyDay([F1, F2t], conn)), plan([['F1', 'A01'], ['F2', 'R01']], crews));
    expect(s.terms.tightConnection).toBe(10 * 11 * 5);
    expect(s.total).toBe(700 + 1000 + 210 + 550);
  });

  it('one gate change, early and late', () => {
    const eff = noDisruptions(tinyDay([F1, F2], conn));
    const prev = plan([['F1', 'A01'], ['F2', 'A02']], crews);
    const next = plan([['F1', 'A01'], ['F2', 'R01']], crews);
    // F2 touches 50 local + 10 transfer = 60 pax: 150 + 20×60 = 1350
    const early = score(A, eff, next, undefined, { prev, now: 500 }); // arrival 640 is 140 min away
    expect(early.terms.gateChange).toBe(1350);
    expect(early.counts.gateChanges).toBe(1);
    expect(early.total).toBe(1910 + 1350);
    const late = score(A, eff, next, undefined, { prev, now: 600 }); // 40 min before arrival → ×2
    expect(late.terms.gateChange).toBe(2700);
    expect(diffPlans(prev, next)).toEqual({ gateMoves: [{ flight: 'F2', from: 'A02', to: 'R01' }], crewMoves: [] });
  });

  it('one crew change', () => {
    const eff = noDisruptions(tinyDay([F1, F2], conn));
    const prev = plan([['F1', 'A01'], ['F2', 'R01']], crews.map(([t, c]) => [t, t === 'F2/DEP' ? 'C4' : c]));
    const next = plan([['F1', 'A01'], ['F2', 'R01']], crews);
    expect(score(A, eff, next, undefined, { prev, now: 500 }).terms.crewChange).toBe(100); // F2/DEP at 695
    expect(score(A, eff, next, undefined, { prev, now: 650 }).terms.crewChange).toBe(200); // 45 min ahead → ×2
  });

  it('overflow apron and standby crew are expensive and counted', () => {
    const eff = noDisruptions(tinyDay([F1, F2], conn));
    const o = score(A, eff, plan([['F1', 'A01'], ['F2', 'OVF']], crews));
    // walk 500 (F1 only), overflow 20000 + 50×40, transfer 10×40; slack 720-600-40-25 = 55
    expect(o.terms).toMatchObject({ walk: 500, overflow: 22000, transferWalk: 400 });
    expect(o.total).toBe(22900);
    expect(o.counts.overflow).toBe(1);
    const sb = plan([['F1', 'A01'], ['F2', 'A02']], crews.map(([t, c]) => [t, t.startsWith('F2') ? 'STANDBY' : c]));
    const s = score(A, eff, sb);
    expect(check(A, eff, sb)).toEqual([]);
    expect(s.terms.standby).toBe(6000);
    expect(s.counts.standbyTasks).toBe(2);
    expect(s.total).toBe(500 + 400 + 30 + 6000);
  });
});

describe('checker: exact boundaries and messages', () => {
  it('gate buffer is exact: 9 min gap conflicts, 10 min gap does not', () => {
    const F3a = f('F3', 669, 720, 50), F3b = f('F3', 670, 720, 50);
    const cr: [string, string][] = [['F1/ARR', 'C1'], ['F1/DEP', 'C1'], ['F3/ARR', 'C3'], ['F3/DEP', 'C3']];
    const bad = check(A, noDisruptions(tinyDay([F1, F3a])), plan([['F1', 'A01'], ['F3', 'A01']], cr));
    expect(kinds(bad)).toEqual(['GATE_OVERLAP']);
    expect(bad[0]!.message).toBe('gate A01: F1 [10:00,11:00) and F3 [11:09,12:00) closer than the 10 min buffer');
    expect(check(A, noDisruptions(tinyDay([F1, F3b])), plan([['F1', 'A01'], ['F3', 'A01']], cr))).toEqual([]);
  });

  it('size, zone and adjacency', () => {
    const W = f('W1', 600, 700, 200, 'B788', 'INTL');
    const cr: [string, string][] = [['F1/ARR', 'C1'], ['F1/DEP', 'C1'], ['W1/ARR', 'C2'], ['W1/DEP', 'C2']];
    const vs = check(A, noDisruptions(tinyDay([F1, W])), plan([['F1', 'A03'], ['W1', 'A02']], cr));
    expect(kinds(vs)).toEqual(['ADJACENCY']);
    expect(vs[0]!.message).toContain('size 3 at A02');
    const vs2 = check(A, noDisruptions(tinyDay([F1, W])), plan([['F1', 'A02'], ['W1', 'A01']], cr));
    expect(kinds(vs2)).toEqual(['GATE_TOO_SMALL', 'GATE_ZONE']);
  });

  it('structural problems', () => {
    const vs = check(A, noDisruptions(tinyDay([F1, F2])), plan([['F1', 'A01'], ['F1', 'A03'], ['F9', 'A01']], [['F1/ARR', 'C1'], ['F2/ARR', 'NOPE']]));
    expect(kinds(vs)).toEqual(['DUPLICATE', 'TASK_UNASSIGNED', 'TASK_UNASSIGNED', 'UNASSIGNED', 'UNKNOWN_REF', 'UNKNOWN_REF']);
  });

  it('crew rules: skill (wide, remote), shift with depot travel, chaining with travel', () => {
    const W = f('W1', 600, 700, 200, 'B788', 'INTL');
    const skill = check(A, noDisruptions(tinyDay([W])), plan([['W1', 'R01']], [['W1/ARR', 'C1'], ['W1/DEP', 'C2']]));
    expect(kinds(skill)).toEqual(['CREW_SKILL']);
    expect(skill[0]!.message).toContain('lacks WIDE');
    // remote stand needs REMOTE on top of the aircraft skill: C2 has it, a crew without it fails
    const noRemote = { ...tinyDay([F1]), crews: [{ id: 'CN', kind: 'ROSTER' as const, shiftStart: 360, shiftEnd: 900, skills: ['NARROW' as const] }, tinyDay([]).crews.at(-1)!] };
    expect(kinds(check(A, noDisruptions(noRemote), plan([['F1', 'A01']], [['F1/ARR', 'CN'], ['F1/DEP', 'CN']])))).toEqual([]);
    const rem = check(A, noDisruptions(noRemote), plan([['F1', 'R01']], [['F1/ARR', 'CN'], ['F1/DEP', 'CN']]));
    expect(kinds(rem)).toEqual(['CREW_SKILL', 'CREW_SKILL']);
    expect(rem[0]!.message).toContain('lacks REMOTE');
    // F1/ARR [600,620) at A01 and Fx/ARR [621,641) at R01: travel A01->R01 is 5 min → conflict
    const Fx = f('FX', 621, 700, 10);
    const chain = check(A, noDisruptions(tinyDay([F1, Fx])), plan([['F1', 'A01'], ['FX', 'R01']], [['F1/ARR', 'C1'], ['F1/DEP', 'C3'], ['FX/ARR', 'C1'], ['FX/DEP', 'C3']]));
    expect(kinds(chain)).toEqual(['CREW_OVERLAP']);
    // shift ends 900; task ending 895 at A01 needs 3 min back to the depot: OK; ending 898: not OK
    const late = (dep: number): string[] => kinds(check(A, noDisruptions(tinyDay([f('L1', dep - 60, dep, 10)])),
      plan([['L1', 'A01']], [['L1/ARR', 'C3'], ['L1/DEP', 'C1']])));
    expect(late(897)).toEqual([]);
    expect(late(898)).toEqual(['CREW_SHIFT']);
  });
});

describe('validateDay', () => {
  it('accepts the tiny day and rejects broken invariants', () => {
    expect(validateDay(A, tinyDay([F1, F2], conn))).toEqual([]);
    expect(validateDay(A, tinyDay([f('F1', 600, 639, 1)]))).toEqual(['F1: on stand 39 min, below A320 minimum turn 40']);
    expect(validateDay(A, tinyDay([F2, F1]))).toContain('flights not strictly sorted at F1');
    expect(validateDay(A, tinyDay([F1], [{ from: 'F1', to: 'F9', pax: 1 }]))).toContain('connection F1->F9 references an unknown flight');
  });
});

describe('disruptions and the frozen rules', () => {
  const scn = (ds: Disruption[]): Scenario => ({ schema: 1, dayHash: 'tiny', seed: 't', intensity: 1000, disruptions: ds });
  const day = tinyDay([F1, F2], conn);

  it('knock-on: late arrival pushes departure to arr + min turn; swaps change size and pax', () => {
    const e = applyDisruptions(A, day, scn([
      { id: 'd1', at: 500, kind: 'ARR_DELAY', flight: 'F1', deltaMin: 40 },
      { id: 'd2', at: 500, kind: 'AIRCRAFT_SWAP', flight: 'F2', newType: 'B788' },
    ]));
    expect(e.day.flights.find((x) => x.id === 'F1')).toMatchObject({ arr: 640, dep: 680 });
    expect(e.day.flights.find((x) => x.id === 'F2')).toMatchObject({ arr: 640, dep: 720, type: 'B788', pax: 69 }); // 50×250/180 floored
    const c = applyDisruptions(A, day, scn([{ id: 'c', at: 100, kind: 'CANCEL', flight: 'F2' }]));
    expect(c.day.flights.map((x) => x.id)).toEqual(['F1']);
    expect(c.day.connections).toEqual([]);
  });

  it('upTo only applies what is known by then', () => {
    const s = scn([{ id: 'd1', at: 550, kind: 'DEP_DELAY', flight: 'F1', deltaMin: 30 }]);
    expect(applyDisruptions(A, day, s, 549).day.flights[0]!.dep).toBe(660);
    expect(applyDisruptions(A, day, s, 550).day.flights[0]!.dep).toBe(690);
  });

  it('rejects disruptions that rewrite the past', () => {
    expect(() => applyDisruptions(A, day, scn([{ id: 'x', at: 600, kind: 'ARR_DELAY', flight: 'F1', deltaMin: 10 }]))).toThrow(DisruptionError);
    expect(() => applyDisruptions(A, day, scn([{ id: 'x', at: 500, kind: 'GATE_CLOSED', gate: 'A01', from: 400, to: 700 }]))).toThrow(DisruptionError);
    expect(() => applyDisruptions(A, day, scn([{ id: 'x', at: 500, kind: 'GATE_CLOSED', gate: 'OVF', from: 500, to: 700 }]))).toThrow(DisruptionError);
  });

  it('closure on an occupied gate: the parked aircraft stays (grandfathered), newcomers are blocked', () => {
    // F1 parked on A01 since 10:00; A01 closes 10:30-11:30. F1 is legal; F2 arriving 10:40 on A01 would not be.
    const e = applyDisruptions(A, day, scn([{ id: 'g', at: 630, kind: 'GATE_CLOSED', gate: 'A01', from: 630, to: 690 }]));
    expect(check(A, e, plan([['F1', 'A01'], ['F2', 'R01']], crews))).toEqual([]);
    const blocked = check(A, e, plan([['F1', 'A02'], ['F2', 'A01']], crews));
    expect(kinds(blocked)).toEqual(['GATE_CLOSED']);
    expect(blocked[0]!.flights).toEqual(['F2']);
  });

  it('crew absence: task in progress is finished, later tasks are blocked', () => {
    const e = applyDisruptions(A, day, scn([{ id: 'a', at: 610, kind: 'CREW_ABSENT', crew: 'C1', from: 610, to: 900 }]));
    const vs = check(A, e, plan([['F1', 'A01'], ['F2', 'R01']], crews));
    expect(vs.map((v) => `${v.kind} ${v.tasks.join(',')}`)).toEqual(['CREW_ABSENT F1/DEP']); // F1/ARR started 600 < 610
  });

  it('FROZEN_MOVED: a parked aircraft or started task cannot change', () => {
    const eff = noDisruptions(day);
    const prev = plan([['F1', 'A01'], ['F2', 'R01']], crews);
    const moved = plan([['F1', 'A03'], ['F2', 'R01']], crews);
    expect(kinds(checkRepair(A, eff, prev, moved, 600))).toEqual(['FROZEN_MOVED']);
    expect(checkRepair(A, eff, prev, moved, 599)).toEqual([]);
    const recrewed = plan([['F1', 'A01'], ['F2', 'R01']], crews.map(([t, c]) => [t, t === 'F1/ARR' ? 'C4' : c]));
    expect(kinds(checkRepair(A, eff, prev, recrewed, 600))).toEqual(['FROZEN_MOVED']);
    expect(checkRepair(A, eff, prev, recrewed, 599)).toEqual([]);
  });
});
