// Airport generator. The layout is structural (fixed per preset) so that airports are
// comparable; the seed varies details (swing gates, regional-only stands, walking jitter).
// Each gate draws from stream(seed, 'gate', id): adding a gate never changes another.
import { cmpStr } from '../canonical.ts';
import { idivCeil } from '../intmath.ts';
import type { AdjacencyRule, AircraftType, Airport, Gate, SizeClass, Zone } from '../model.ts';
import { OVERFLOW_GATE, SCHEMA } from '../model.ts';
import { stream } from '../prng.ts';

export const AIRCRAFT: AircraftType[] = [
  { code: 'A320', size: 2, seats: 180, minTurnMin: 40, arrSvcMin: 20, depSvcMin: 25, crewSkill: 'NARROW' },
  { code: 'A321', size: 2, seats: 220, minTurnMin: 45, arrSvcMin: 20, depSvcMin: 30, crewSkill: 'NARROW' },
  { code: 'A333', size: 3, seats: 290, minTurnMin: 80, arrSvcMin: 30, depSvcMin: 50, crewSkill: 'WIDE' },
  { code: 'A388', size: 4, seats: 500, minTurnMin: 120, arrSvcMin: 45, depSvcMin: 70, crewSkill: 'SUPER' },
  { code: 'B738', size: 2, seats: 189, minTurnMin: 40, arrSvcMin: 20, depSvcMin: 25, crewSkill: 'NARROW' },
  { code: 'B77W', size: 3, seats: 370, minTurnMin: 90, arrSvcMin: 35, depSvcMin: 55, crewSkill: 'WIDE' },
  { code: 'B788', size: 3, seats: 250, minTurnMin: 75, arrSvcMin: 30, depSvcMin: 45, crewSkill: 'WIDE' },
  { code: 'E175', size: 1, seats: 76, minTurnMin: 30, arrSvcMin: 15, depSvcMin: 20, crewSkill: 'NARROW' },
];

export type AirportPreset = 'standard' | 'small';

interface PierSpec { pier: string; terminal: string; baseX: number; zones: Zone[]; swing: boolean; superSlot: boolean; }

const TERMINAL_CENTER: Record<string, number> = { T1: 150, T2: 1050 };
const WALK_M_PER_MIN = 70;
const DRIVE_M_PER_MIN = 250;
const DEPOT = { x: 600, y: -150 };

/**
 * Pier template, along the spine from the root:
 *   01 narrow · 02 narrow · 03 MARS (03 wide parent, 03L/03R narrow sub-stands) · 04 narrow ·
 *   05 wide (super on piers with superSlot) · 06 narrow, wingspan-limited by 05 · 07 MARS · 08 small
 */
function pierGates(seed: string, p: PierSpec, slots: number[]): { gates: Gate[]; rules: AdjacencyRule[] } {
  const gates: Gate[] = [];
  const rules: AdjacencyRule[] = [];
  const center = TERMINAL_CENTER[p.terminal]!;
  const mk = (id: string, maxSize: SizeClass, slot: number, dx: number): Gate => {
    const r = stream(seed, 'gate', id);
    const swing = p.swing && r.chance(350);
    const x = p.baseX + (slot % 2 === 1 ? -40 : 40) + dx;
    const y = 60 + 60 * slot;
    const walkMin = 2 + idivCeil(Math.abs(p.baseX - center) + y, WALK_M_PER_MIN) + r.int(0, 2);
    return { id, kind: 'CONTACT', maxSize, zones: swing ? ['DOM', 'INTL'] : [...p.zones], terminal: p.terminal, pier: p.pier, x, y, walkMin };
  };
  const id = (n: number, suffix = ''): string => `${p.pier}${String(n).padStart(2, '0')}${suffix}`;
  for (const slot of slots) {
    switch (slot) {
      case 3: case 7: {
        const parent = mk(id(slot), 3, slot, 0);
        gates.push(parent, mk(id(slot, 'L'), 2, slot, -15), mk(id(slot, 'R'), 2, slot, 15));
        rules.push({ a: id(slot), b: id(slot, 'L'), ifAtLeast: 1, thenAtMost: 0 });
        rules.push({ a: id(slot), b: id(slot, 'R'), ifAtLeast: 1, thenAtMost: 0 });
        break;
      }
      case 5:
        gates.push(mk(id(5), p.superSlot ? 4 : 3, slot, 0));
        if (slots.includes(6)) rules.push({ a: id(5), b: id(6), ifAtLeast: 3, thenAtMost: 1 });
        if (p.superSlot && slots.includes(4)) rules.push({ a: id(5), b: id(4), ifAtLeast: 4, thenAtMost: 0 });
        break;
      case 8: {
        const r = stream(seed, 'gate', id(8), 'size');
        gates.push(mk(id(8), r.chance(500) ? 1 : 2, slot, 0));
        break;
      }
      default:
        gates.push(mk(id(slot), 2, slot, 0));
    }
  }
  return { gates, rules };
}

export function genAirport(seed: string, preset: AirportPreset = 'standard'): Airport {
  let gates: Gate[] = [];
  let rules: AdjacencyRule[] = [];
  const remote: { size: SizeClass; terminal: string }[] = [];
  if (preset === 'standard') {
    const piers: PierSpec[] = [
      { pier: 'A', terminal: 'T1', baseX: 0, zones: ['DOM'], swing: false, superSlot: false },
      { pier: 'B', terminal: 'T1', baseX: 300, zones: ['DOM'], swing: true, superSlot: false },
      { pier: 'C', terminal: 'T2', baseX: 900, zones: ['INTL'], swing: false, superSlot: true },
      { pier: 'D', terminal: 'T2', baseX: 1200, zones: ['INTL'], swing: true, superSlot: true },
    ];
    for (const p of piers) {
      const r = pierGates(seed, p, [1, 2, 3, 4, 5, 6, 7, 8]);
      gates.push(...r.gates); rules.push(...r.rules);
    }
    for (let i = 0; i < 7; i++) remote.push({ size: 2, terminal: i < 4 ? 'T1' : 'T2' });
    for (let i = 0; i < 4; i++) remote.push({ size: 3, terminal: 'T2' });
    remote.push({ size: 4, terminal: 'T2' });
  } else {
    const r = pierGates(seed, { pier: 'A', terminal: 'T1', baseX: 0, zones: ['DOM', 'INTL'], swing: false, superSlot: false }, [1, 3, 5, 6]);
    gates.push(...r.gates); rules.push(...r.rules);
    remote.push({ size: 2, terminal: 'T1' }, { size: 3, terminal: 'T1' });
  }
  remote.forEach((s, i) => {
    const id = `R${String(i + 1).padStart(2, '0')}`;
    const r = stream(seed, 'gate', id);
    gates.push({ id, kind: 'REMOTE', maxSize: s.size, zones: ['DOM', 'INTL'], terminal: s.terminal, pier: 'R', x: 1500 + 80 * i, y: 500, walkMin: 4 + r.int(0, 2) });
  });
  gates.push({ id: OVERFLOW_GATE, kind: 'OVERFLOW', maxSize: 4, zones: ['DOM', 'INTL'], terminal: 'T2', pier: 'X', x: 2600, y: 900, walkMin: 6 });

  gates = gates.sort((a, b) => cmpStr(a.id, b.id));
  rules = rules.sort((a, b) => cmpStr(a.a, b.a) || cmpStr(a.b, b.b));
  const remoteBusMin = 12;

  // Passenger transfer time: along piers via the terminal core; remote/overflow via bus.
  const paxWalk = gates.map((g1) => gates.map((g2) => paxTransfer(g1, g2, remoteBusMin)));
  const drive = (ax: number, ay: number, bx: number, by: number): number =>
    2 + idivCeil(Math.abs(ax - bx) + Math.abs(ay - by), DRIVE_M_PER_MIN);
  const crewTravel = gates.map((g1) => gates.map((g2) => (g1.id === g2.id ? 0 : drive(g1.x, g1.y, g2.x, g2.y))));
  const crewDepot = gates.map((g) => drive(DEPOT.x, DEPOT.y, g.x, g.y));

  return {
    schema: SCHEMA,
    id: `${preset}:${seed}`,
    aircraftTypes: preset === 'small' ? AIRCRAFT.filter((t) => t.size <= 3) : [...AIRCRAFT],
    gates,
    adjacency: rules,
    gateBufferMin: 10,
    paxWalk,
    crewTravel,
    crewDepot,
    mctMin: 25,
    remoteBusMin,
  };
}

function paxTransfer(a: Gate, b: Gate, bus: number): number {
  if (a.id === b.id) return 0;
  const interTerminal = a.terminal !== b.terminal ? 6 : 0;
  if (a.kind !== 'CONTACT' || b.kind !== 'CONTACT') {
    const busA = a.kind === 'CONTACT' ? 0 : a.kind === 'OVERFLOW' ? 2 * bus : bus;
    const busB = b.kind === 'CONTACT' ? 0 : b.kind === 'OVERFLOW' ? 2 * bus : bus;
    return a.walkMin + b.walkMin + busA + busB + interTerminal;
  }
  // contact to contact: walk along the pier spine(s)
  if (a.pier === b.pier) return 2 + idivCeil(Math.abs(a.y - b.y), WALK_M_PER_MIN);
  const spineA = pierBase(a), spineB = pierBase(b);
  return 2 + interTerminal + idivCeil(a.y + Math.abs(spineA - spineB) + b.y, WALK_M_PER_MIN);
}

const PIER_BASE: Record<string, number> = { A: 0, B: 300, C: 900, D: 1200 };
const pierBase = (g: Gate): number => PIER_BASE[g.pier] ?? 0;
