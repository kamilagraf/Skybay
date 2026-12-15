// Day statistics: how busy, how tight, and how much overflow is provably unavoidable.
import { idiv } from './intmath.ts';
import { Lookup, deriveTasks } from './lookup.ts';
import type { Airport, Day, Gate, SizeClass, Zone } from './model.ts';

export interface ClassPressure {
  label: string;
  minSize: SizeClass;
  zone: Zone | null;
  peakDemand: number;
  peakAt: number;
  contactCap: number;
  remoteCap: number;
  /** Minutes with demand >= 90% of contact capacity. */
  minutesTight: number;
  /** Minutes with demand > contact capacity: some aircraft must go remote. */
  minutesOverContact: number;
  /**
   * Max over the day of demand - (contact + remote capacity). A valid lower bound on aircraft that
   * must be on the overflow apron at once (buffers, zones of other classes and wingspan rules only
   * make it worse).
   */
  overflowLowerBound: number;
}

export interface DaySummary {
  flights: number;
  arrivals: number;
  departures: number;
  movements: number;
  originating: number;
  nightStops: number;
  bySize: number[]; // index 0..3 = size 1..4
  byZone: Record<Zone, number>;
  connections: number;
  transferPax: number;
  localPax: number;
  rosterCrews: number;
  hourly: { hour: number; arr: number; dep: number }[];
  pressure: ClassPressure[];
  crewPeakTasks: number;
  crewPeakAt: number;
  crewsOnShiftAtPeak: number;
}

/** Simultaneously usable gates among `gates` for aircraft of size >= k (MARS-aware). */
export function gateCapacity(airport: Airport, k: number, pred: (g: Gate) => boolean): number {
  const ok = (g: Gate | undefined): boolean => !!g && g.kind !== 'OVERFLOW' && g.maxSize >= k && pred(g);
  const byId = new Map(airport.gates.map((g) => [g.id, g] as const));
  let cap = airport.gates.filter(ok).length;
  const children = new Map<string, string[]>();
  for (const r of airport.adjacency) {
    if (r.ifAtLeast === 1 && r.thenAtMost === 0) (children.get(r.a) ?? children.set(r.a, []).get(r.a)!).push(r.b);
  }
  for (const [p, kids] of [...children.entries()].sort()) {
    const pOk = ok(byId.get(p)) ? 1 : 0;
    const kOk = kids.filter((c) => ok(byId.get(c))).length;
    cap -= pOk + kOk - Math.max(pOk, kOk);
  }
  return cap;
}

export function summarize(airport: Airport, day: Day): DaySummary {
  const L = new Lookup(airport, day);
  const end = Math.max(1440, ...day.flights.map((f) => f.dep)) + 1;
  const hourly = Array.from({ length: 25 }, (_, hour) => ({ hour, arr: 0, dep: 0 }));
  const bySize = [0, 0, 0, 0];
  const byZone: Record<Zone, number> = { DOM: 0, INTL: 0 };
  let arrivals = 0, departures = 0, originating = 0, nightStops = 0, localPax = 0;
  for (const f of day.flights) {
    bySize[L.type(f).size - 1]!++;
    byZone[f.zone]++;
    localPax += f.pax;
    if (f.arrNo !== null) { arrivals++; hourly[Math.min(24, idiv(f.arr, 60))]!.arr++; } else originating++;
    if (f.depNo !== null) { departures++; hourly[Math.min(24, idiv(f.dep, 60))]!.dep++; } else nightStops++;
  }

  const classes: { label: string; minSize: SizeClass; zone: Zone | null }[] = [
    { label: 'any size', minSize: 1, zone: null },
    { label: 'narrow+', minSize: 2, zone: null },
    { label: 'wide+', minSize: 3, zone: null },
    { label: 'wide+ INTL', minSize: 3, zone: 'INTL' },
    { label: 'super', minSize: 4, zone: null },
  ];
  const pressure = classes.map(({ label, minSize, zone }) => {
    const diff = new Array<number>(end + 1).fill(0);
    for (const f of day.flights) {
      if (L.type(f).size < minSize || (zone && f.zone !== zone)) continue;
      diff[f.arr]!++; diff[f.dep]!--;
    }
    const zp = (g: Gate): boolean => zone === null || g.zones.includes(zone);
    const contactCap = gateCapacity(airport, minSize, (g) => g.kind === 'CONTACT' && zp(g));
    const remoteCap = gateCapacity(airport, minSize, (g) => g.kind === 'REMOTE' && zp(g));
    let d = 0, peakDemand = 0, peakAt = 0, minutesTight = 0, minutesOverContact = 0, overflowLowerBound = 0;
    for (let t = 0; t < end; t++) {
      d += diff[t]!;
      if (d > peakDemand) { peakDemand = d; peakAt = t; }
      if (d * 10 >= contactCap * 9 && d > 0) minutesTight++;
      if (d > contactCap) minutesOverContact++;
      overflowLowerBound = Math.max(overflowLowerBound, d - contactCap - remoteCap);
    }
    return { label, minSize, zone, peakDemand, peakAt, contactCap, remoteCap, minutesTight, minutesOverContact, overflowLowerBound };
  });

  const tasks = deriveTasks(airport, day);
  const tdiff = new Array<number>(end + 1).fill(0);
  for (const t of tasks) { tdiff[t.start]!++; tdiff[t.end]!--; }
  let cur = 0, crewPeakTasks = 0, crewPeakAt = 0;
  for (let t = 0; t < end; t++) { cur += tdiff[t]!; if (cur > crewPeakTasks) { crewPeakTasks = cur; crewPeakAt = t; } }
  const roster = day.crews.filter((c) => c.kind === 'ROSTER');

  let transferPax = 0;
  for (const c of day.connections) transferPax += c.pax;
  return {
    flights: day.flights.length, arrivals, departures, movements: arrivals + departures, originating, nightStops,
    bySize, byZone, connections: day.connections.length, transferPax, localPax, rosterCrews: roster.length,
    hourly, pressure, crewPeakTasks, crewPeakAt,
    crewsOnShiftAtPeak: roster.filter((c) => c.shiftStart <= crewPeakAt && crewPeakAt < c.shiftEnd).length,
  };
}
