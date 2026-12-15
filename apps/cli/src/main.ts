// skybay CLI: the I/O edge. All logic lives in @skybay/core; this file parses args, talks to
// the store and prints.
import {
  applyDisruptions, check, checkRepair, diffPlans, fixtures, genScenario, genWorld, hhmm, score,
  summarize, DEFAULT_WEIGHTS, type Airport, type Day, type EffectiveDay, type Plan, type Scenario,
  type Violation, type AirportPreset, canonicalize,
} from '@skybay/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openStore, type Kind, type Store } from '@skybay/store';

type Args = { _: string[]; [k: string]: string | boolean | string[] };

function parse(argv: string[]): Args {
  const a: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x.startsWith('--')) {
      const k = x.slice(2);
      const nxt = argv[i + 1];
      if (nxt === undefined || nxt.startsWith('--')) a[k] = true;
      else { a[k] = nxt; i++; }
    } else a._.push(x);
  }
  return a;
}

class UsageError extends Error {}
const str = (a: Args, k: string, def?: string): string => {
  const v = a[k];
  if (typeof v === 'string') return v;
  if (def !== undefined) return def;
  throw new UsageError(`missing --${k}`);
};
const opt = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' ? (a[k] as string) : undefined);
function time(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  if (/^\d+$/.test(s)) return Number(s);
  throw new UsageError(`bad time '${s}' (use HH:MM or minutes)`);
}
const short = (h: string): string => h.slice(0, 12);
const n = (x: number): string => x.toLocaleString('en-US');
const pad = (s: string | number, w: number): string => String(s).padStart(w);
const padR = (s: string | number, w: number): string => String(s).padEnd(w);

function load<T>(st: Store, ref: string, kind: Kind): { hash: string; value: T } {
  const hash = st.resolve(ref);
  const o = st.get<T>(hash);
  if (o.kind !== kind) throw new UsageError(`${ref} is a ${o.kind}, expected ${kind}`);
  return { hash, value: o.value };
}

interface Ctx { airport: Airport; day: Day; dayHash: string; scenario: Scenario | null; scenarioHash: string | null; upTo: number | null; eff: EffectiveDay; }

function context(st: Store, dayRef: string, scnRef: string | undefined | null, upToArg: string | undefined): Ctx {
  const { hash: dayHash, value: day } = load<Day>(st, dayRef, 'day');
  const airport = load<Airport>(st, day.airportHash, 'airport').value;
  let scenario: Scenario | null = null, scenarioHash: string | null = null;
  if (scnRef) {
    ({ hash: scenarioHash, value: scenario } = load<Scenario>(st, scnRef, 'scenario'));
    if (scenario.dayHash !== dayHash) throw new UsageError(`scenario ${short(scenarioHash)} belongs to another day`);
  }
  const upTo = upToArg === undefined ? null : time(upToArg);
  return { airport, day, dayHash, scenario, scenarioHash, upTo, eff: applyDisruptions(airport, day, scenario, upTo) };
}

// ---------------------------------------------------------------------------------------

function cmdGen(st: Store, a: Args): void {
  const seed = str(a, 'seed');
  const preset = str(a, 'preset', 'standard') as AirportPreset;
  const params: { flights?: number; crews?: number } = {};
  if (opt(a, 'flights')) params.flights = Number(opt(a, 'flights'));
  if (opt(a, 'crews')) params.crews = Number(opt(a, 'crews'));
  const w = genWorld(seed, preset, params);
  st.put('airport', w.airport);
  st.put('day', w.day);
  st.setRef(`airport:${preset}:${seed}`, w.airportHash);
  st.setRef(`day:${preset}:${seed}`, w.dayHash);
  const s = summarize(w.airport, w.day);
  const ap = w.airport;
  const contact = ap.gates.filter((g) => g.kind === 'CONTACT');
  const remote = ap.gates.filter((g) => g.kind === 'REMOTE');
  const mars = ap.adjacency.filter((r) => r.ifAtLeast === 1 && r.thenAtMost === 0).length;

  console.log(`Skybay day  seed=${seed}  preset=${preset}`);
  console.log(`airport  ${contact.length + remote.length} stands: ${contact.length} contact (${contact.filter((g) => g.maxSize >= 3).length} wide-capable, ${contact.filter((g) => g.maxSize >= 4).length} super), ${remote.length} remote (${remote.filter((g) => g.maxSize >= 3).length} wide-capable), + overflow apron`);
  console.log(`         ${ap.adjacency.length} adjacency rules (${mars} MARS sub-stand, ${ap.adjacency.length - mars} wingspan) · ${contact.filter((g) => g.zones.length > 1).length} swing gates · buffer ${ap.gateBufferMin} min`);
  console.log(`day      ${s.flights} flights (aircraft visits) = ${s.movements} movements (${s.arrivals} arrivals + ${s.departures} departures)`);
  console.log(`         ${s.originating} on stand at day start · ${s.nightStops} night-stops · by size: regional ${s.bySize[0]}, narrow ${s.bySize[1]}, wide ${s.bySize[2]}, super ${s.bySize[3]} · DOM ${s.byZone.DOM}, INTL ${s.byZone.INTL}`);
  console.log(`         ${n(s.connections)} connections (${n(s.transferPax)} transfer pax) · ${n(s.localPax)} local pax · ${s.rosterCrews} roster crews + standby pool`);
  console.log('');
  console.log('Movements per hour');
  const max = Math.max(...s.hourly.map((h) => h.arr + h.dep));
  for (const h of s.hourly) {
    if (h.arr + h.dep === 0) continue;
    const bar = '▇'.repeat(Math.round(((h.arr + h.dep) * 40) / max));
    console.log(`  ${h.hour === 24 ? '24+' : String(h.hour).padStart(2, '0') + ' '} ${pad(h.arr, 3)} arr ${pad(h.dep, 3)} dep  ${bar}`);
  }
  console.log('');
  console.log('Gate pressure: peak aircraft on the ground vs simultaneously usable stands');
  console.log(`  ${padR('class', 11)} ${pad('peak', 4)} ${pad('at', 6)} ${pad('contact', 8)} ${pad('remote', 7)} ${pad('≥90% contact', 13)} ${pad('> contact', 10)} ${pad('provable overflow', 18)}`);
  for (const p of s.pressure) {
    console.log(`  ${padR(p.label, 11)} ${pad(p.peakDemand, 4)} ${pad(hhmm(p.peakAt), 6)} ${pad(p.contactCap, 8)} ${pad(p.remoteCap, 7)} ${pad(p.minutesTight + ' min', 13)} ${pad(p.minutesOverContact + ' min', 10)} ${pad(p.overflowLowerBound, 18)}`);
  }
  const wide = s.pressure.find((p) => p.label === 'wide+')!;
  console.log(`  wide-body tightness: ${wide.minutesTight} min at ≥90% of wide contact stands, ${wide.minutesOverContact} min where wide-bodies must go remote`);
  console.log(`Crew: peak ${s.crewPeakTasks} simultaneous tasks at ${hhmm(s.crewPeakAt)}; ${s.crewsOnShiftAtPeak} roster crews on shift then`);
  const lb = Math.max(...s.pressure.map((p) => p.overflowLowerBound));
  console.log(lb > 0
    ? `!!! OVERFLOW UNAVOIDABLE: at least ${lb} aircraft must use the overflow apron at once, even with a perfect plan`
    : 'Overflow: none provably required (a good plan should use 0 overflow on this day)');
  console.log('');
  console.log(`airport ${w.airportHash}  (ref airport:${preset}:${seed})`);
  console.log(`day     ${w.dayHash}  (ref day:${preset}:${seed})`);
  const out = opt(a, 'out');
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/airport.json`, canonicalize(w.airport));
    writeFileSync(`${out}/day.json`, canonicalize(w.day));
  }
}

function cmdDisrupt(st: Store, a: Args): void {
  const c = context(st, str(a, 'day'), null, undefined);
  const seed = str(a, 'seed');
  const intensity = Number(str(a, 'intensity', '1000'));
  const scn = genScenario(c.airport, c.day, c.dayHash, seed, intensity);
  const hash = st.put('scenario', scn);
  st.setRef(`scenario:${short(c.dayHash)}:${seed}`, hash);
  const counts = new Map<string, number>();
  for (const d of scn.disruptions) {
    const k = d.kind === 'ARR_DELAY' && d.deltaMin < 0 ? 'ARR_EARLY' : d.kind;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const eff = applyDisruptions(c.airport, c.day, scn); // validates
  console.log(`scenario seed=${seed} intensity=${intensity}‰ for day ${short(c.dayHash)}: ${scn.disruptions.length} disruptions`);
  console.log('  ' + [...counts.entries()].sort().map(([k, v]) => `${k} ${v}`).join(' · '));
  console.log(`  after all: ${eff.day.flights.length} flights, ${eff.closures.length} gate closures, ${eff.absences.length} crew absences`);
  const show = Number(str(a, 'show', '8'));
  for (const d of scn.disruptions.slice(0, show)) {
    const body = d.kind === 'ARR_DELAY' || d.kind === 'DEP_DELAY' ? `${d.flight} ${d.deltaMin > 0 ? '+' : ''}${d.deltaMin} min`
      : d.kind === 'GATE_CLOSED' ? `${d.gate} ${hhmm(d.from)}-${hhmm(d.to)}`
      : d.kind === 'CREW_ABSENT' ? `${d.crew} ${hhmm(d.from)}-${hhmm(d.to)}`
      : d.kind === 'AIRCRAFT_SWAP' ? `${d.flight} -> ${d.newType}` : d.flight;
    console.log(`  known ${hhmm(d.at)}  ${padR(d.kind, 13)} ${body}`);
  }
  if (scn.disruptions.length > show) console.log(`  … ${scn.disruptions.length - show} more`);
  console.log(`scenario ${hash}  (ref scenario:${short(c.dayHash)}:${seed})`);
}

function cmdFixture(st: Store, a: Args): void {
  const which = a._[1];
  const c = context(st, str(a, 'day'), opt(a, 'scenario'), opt(a, 'upto'));
  let plan: Plan;
  if (which === 'witness') {
    plan = fixtures.witnessPlan(c.airport, c.eff, c.dayHash, c.scenarioHash, c.upTo);
  } else if (which === 'random') {
    const from = opt(a, 'from');
    plan = from
      ? fixtures.perturbPlan(c.airport, c.eff, load<Plan>(st, from, 'plan').value, str(a, 'seed'), Number(str(a, 'perturb', '5')))
      : fixtures.randomPlan(c.airport, c.eff, c.dayHash, str(a, 'seed'));
  } else throw new UsageError('fixture witness|random');
  const hash = st.put('plan', plan);
  const ref = opt(a, 'name');
  if (ref) st.setRef(ref, hash);
  const sc = score(c.airport, c.eff, plan);
  console.log(`TEST FIXTURE (not a planner): ${which} plan, ${plan.gates.length} gate + ${plan.crews.length} crew assignments`);
  console.log(`  contact ${sc.counts.contact} · remote ${sc.counts.remote} · OVERFLOW ${sc.counts.overflow} · standby tasks ${sc.counts.standbyTasks}`);
  console.log(`plan ${hash}${ref ? `  (ref ${ref})` : ''}`);
}

/** --upto wins; otherwise check the plan against what was known when it was made. 'all' = everything. */
function upto(a: Args, plan: Plan): string | undefined {
  const u = opt(a, 'upto');
  if (u === 'all') return undefined;
  return u ?? (plan.asOf === null ? undefined : String(plan.asOf));
}

function printViolations(vs: Violation[], all: boolean): void {
  const byKind = new Map<string, Violation[]>();
  for (const v of vs) byKind.set(v.kind, [...(byKind.get(v.kind) ?? []), v]);
  for (const [k, list] of byKind) {
    console.log(`  ${k} × ${list.length}`);
    for (const v of all ? list : list.slice(0, 3)) console.log(`    - ${v.message}`);
    if (!all && list.length > 3) console.log(`    … ${list.length - 3} more (--all to list)`);
  }
}

function cmdCheck(st: Store, a: Args): void {
  const { hash, value: plan } = load<Plan>(st, str(a, 'plan'), 'plan');
  const scnRef = opt(a, 'scenario') ?? plan.scenarioHash;
  const c = context(st, plan.dayHash, scnRef, upto(a, plan));
  const prevRef = opt(a, 'prev');
  let vs: Violation[];
  let mode = 'plan';
  if (prevRef) {
    const now = time(str(a, 'now'));
    vs = checkRepair(c.airport, c.eff, load<Plan>(st, prevRef, 'plan').value, plan, now);
    mode = `repair of ${short(st.resolve(prevRef))} at ${hhmm(now)}`;
  } else vs = check(c.airport, c.eff, plan);
  console.log(`check ${mode}: plan ${short(hash)} · day ${short(c.dayHash)}${c.scenarioHash ? ` · scenario ${short(c.scenarioHash)}${c.upTo === null ? '' : ` up to ${hhmm(c.upTo)}`}` : ''}`);
  if (vs.length === 0) console.log('  VALID: 0 violations');
  else {
    console.log(`  INVALID: ${vs.length} violations`);
    printViolations(vs, a.all === true);
  }
  const sc = score(c.airport, c.eff, plan);
  if (sc.counts.overflow > 0 || sc.counts.standbyTasks > 0) {
    console.log(`  !!! uses OVERFLOW apron for ${sc.counts.overflow} flights and STANDBY crew for ${sc.counts.standbyTasks} tasks`);
  }
  process.exitCode = vs.length === 0 ? 0 : 1;
}

function cmdScore(st: Store, a: Args): void {
  const { hash, value: plan } = load<Plan>(st, str(a, 'plan'), 'plan');
  const c = context(st, plan.dayHash, opt(a, 'scenario') ?? plan.scenarioHash, upto(a, plan));
  const prevRef = opt(a, 'prev');
  const repair = prevRef ? { prev: load<Plan>(st, prevRef, 'plan').value, now: time(str(a, 'now')) } : undefined;
  const sc = score(c.airport, c.eff, plan, DEFAULT_WEIGHTS, repair);
  console.log(`score plan ${short(hash)}: ${n(sc.total)} pax-min`);
  for (const [k, v] of Object.entries(sc.terms)) console.log(`  ${padR(k, 18)} ${pad(n(v), 12)}`);
  const ct = sc.counts;
  console.log(`  counts: contact ${ct.contact} · remote ${ct.remote} · OVERFLOW ${ct.overflow} · standby tasks ${ct.standbyTasks} · connections ${ct.connections} (tight ${ct.tightConnections}, missed ${ct.missedConnections})${repair ? ` · gate changes ${ct.gateChanges} · crew changes ${ct.crewChanges}` : ''}`);
}

function cmdDiff(st: Store, a: Args): void {
  const [, ra, rb] = a._;
  if (!ra || !rb) throw new UsageError('diff <planA> <planB>');
  const d = diffPlans(load<Plan>(st, ra, 'plan').value, load<Plan>(st, rb, 'plan').value);
  console.log(`${d.gateMoves.length} gate moves, ${d.crewMoves.length} crew moves`);
  for (const m of d.gateMoves.slice(0, 20)) console.log(`  gate ${m.flight}: ${m.from ?? '-'} -> ${m.to ?? '-'}`);
  for (const m of d.crewMoves.slice(0, 20)) console.log(`  crew ${m.task}: ${m.from ?? '-'} -> ${m.to ?? '-'}`);
}

function cmdShow(st: Store, a: Args): void {
  const ref = a._[1];
  if (!ref) throw new UsageError('show <ref>');
  const hash = st.resolve(ref);
  const o = st.get(hash);
  if (a.json) console.log(canonicalize(o.value));
  else console.log(`${o.kind} ${hash} (${canonicalize(o.value).length} canonical bytes)`);
}

function cmdList(st: Store): void {
  for (const o of st.list()) console.log(`${padR(o.kind, 9)} ${o.hash}`);
}

const HELP = `skybay <command> [--db skybay.db]
  gen      --seed S [--preset standard|small] [--flights N] [--crews N] [--out DIR]
  disrupt  --day REF --seed S [--intensity 1000] [--show 8]
  fixture  witness|random --day REF [--scenario REF] [--upto HH:MM] [--seed S] [--from PLAN --perturb K] [--name REF]
  check    --plan REF [--scenario REF] [--upto HH:MM|all] [--prev PLAN --now HH:MM] [--all]
           (default view: the disruptions known when the plan was made, i.e. plan.asOf)
  score    --plan REF [--scenario REF] [--upto HH:MM] [--prev PLAN --now HH:MM]
  diff     PLAN_A PLAN_B
  show     REF [--json]
  list
REF = full hash, unique hash prefix (>= 6 hex chars), or ref name printed by gen/disrupt/fixture.`;

function main(): void {
  const a = parse(process.argv.slice(2));
  const cmd = a._[0];
  if (!cmd || cmd === 'help' || a.help) { console.log(HELP); return; }
  const st = openStore(str(a, 'db', 'skybay.db'));
  try {
    switch (cmd) {
      case 'gen': cmdGen(st, a); break;
      case 'disrupt': cmdDisrupt(st, a); break;
      case 'fixture': cmdFixture(st, a); break;
      case 'check': cmdCheck(st, a); break;
      case 'score': cmdScore(st, a); break;
      case 'diff': cmdDiff(st, a); break;
      case 'show': cmdShow(st, a); break;
      case 'list': cmdList(st); break;
      default: throw new UsageError(`unknown command ${cmd}\n${HELP}`);
    }
  } catch (e) {
    if (process.env.SKYBAY_DEBUG) throw e;
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  } finally {
    st.close();
  }
}

main();
