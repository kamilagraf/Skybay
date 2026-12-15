// Mutation check: break the code on purpose, one bug at a time, and require the test suite
// to fail. Each mutant is applied to the working tree, tested, then restored with `git checkout`.
// Run: node scripts/mutants.ts [name-filter]   (needs a clean working tree for the mutated files)
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

interface Mutant { name: string; file: string; from: string; to: string; /** Not observable given a stated invariant; reported, not counted. */ equivalent?: string; }
const C = 'packages/core/src/';
const MUTANTS: Mutant[] = [
  { name: 'overlap ignores gate buffer', file: C + 'rules.ts', from: 'return aS < bE + buffer && bS < aE + buffer;', to: 'return aS < bE && bS < aE;' },
  { name: 'overlap off-by-one (<=)', file: C + 'rules.ts', from: 'return aS < bE + buffer && bS < aE + buffer;', to: 'return aS <= bE + buffer && bS <= aE + buffer;' },
  { name: 'size fit off-by-one', file: C + 'rules.ts', from: 'return type.size <= gate.maxSize;', to: 'return type.size <= gate.maxSize + 1;' },
  { name: 'zone rule ignored', file: C + 'rules.ts', from: 'return gate.zones.includes(flight.zone);', to: 'return gate.zones.length > 0;' },
  { name: 'closure: no grandfathering', file: C + 'rules.ts', from: ' && !(flight.arr < c.from);', to: ';' },
  { name: 'closure: everything grandfathered', file: C + 'rules.ts', from: ' && !(flight.arr < c.from);', to: ' && !(flight.arr <= c.from);' },
  { name: 'overflow apron gets capacity 1', file: C + 'rules.ts', from: "return gate.kind !== 'OVERFLOW' && overlaps", to: 'return overlaps' },
  { name: 'adjacency limit off-by-one', file: C + 'rules.ts', from: 'sizeB > rule.thenAtMost', to: 'sizeB > rule.thenAtMost + 1' },
  { name: 'remote work needs no REMOTE skill', file: C + 'rules.ts', from: "if (gate && gate.kind !== 'CONTACT') s.push('REMOTE');", to: "if (gate && gate.kind === 'OVERFLOW') s.push('REMOTE');" },
  { name: 'shift ignores depot travel', file: C + 'rules.ts', from: 'task.start - depotMin >= crew.shiftStart && task.end + depotMin <= crew.shiftEnd', to: 'task.start >= crew.shiftStart && task.end <= crew.shiftEnd' },
  { name: 'absence: no grandfathering', file: C + 'rules.ts', from: '&& !(task.start < a.from);', to: ';' },
  { name: 'crew chaining ignores travel', file: C + 'rules.ts', from: 'return t1.end + travel12 <= t2.start || t2.end + travel21 <= t1.start;', to: 'return t1.end <= t2.start || t2.end <= t1.start;' },
  { name: 'frozen gate off-by-one', file: C + 'rules.ts', from: 'return flight.arr <= now;', to: 'return flight.arr < now;' },
  { name: 'checker: adjacency checked one way only', file: C + 'check.ts', from: '      check1(fj, gj, sj, fi, gi, si);\n', to: '' },
  { name: 'checker: forgets unassigned flights', file: C + 'check.ts', from: "if (!seenF.has(f.id)) out.push(v('UNASSIGNED'", to: "if (false) out.push(v('UNASSIGNED'" },
  { name: 'checker: closures never consulted', file: C + 'check.ts', from: 'for (const c of eff.closures) {', to: 'for (const c of []) {' },
  { name: 'checker: skips crew pairs on the same gate', file: C + 'check.ts', from: 'if (crewOf.get(tj.id) !== ci) continue;', to: 'if (crewOf.get(tj.id) !== ci || gateOf.get(tj.flight) === gateOf.get(ti.flight)) continue;' },
  { name: 'checkRepair: crew frozen rule missing', file: C + 'check.ts', from: '    if (!taskFrozen(t, now)) continue;', to: '    if (!taskFrozen(t, now) || true) continue;' },
  { name: 'fast GateBook: ignores rules where gate is b', file: C + 'feasibility.ts', from: 'for (const r of this.rulesTo.get(g.id) ?? []) {', to: 'for (const r of [] as AdjacencyRule[]) {' },
  { name: 'fast CrewBook: ignores absences', file: C + 'feasibility.ts', from: 'for (const a of this.eff.absences) if (a.crew === crewId', to: 'for (const a of this.eff.absences) if (a.crew === "" + crewId + "!"' },
  { name: 'fast GateBook: own private buffer rule', file: C + 'feasibility.ts', from: 'const buffer = this.airport.gateBufferMin;', to: 'const buffer = this.airport.gateBufferMin - 1;' },
  { name: 'score: missed-connection weight 180 -> 170', file: C + 'score.ts', from: 'missedPerPax: 180,', to: 'missedPerPax: 170,' },
  { name: 'score: tight threshold off-by-one', file: C + 'score.ts', from: '} else if (slack < w.tightSlackMin) {', to: '} else if (slack <= w.tightSlackMin) {' },
  { name: 'score: late-change window ignored', file: C + 'score.ts', from: '(event - now <= w.lateChangeMin ? w.lateChangeFactor : 1)', to: '1' },
  { name: 'score: remote bus minutes dropped', file: C + 'score.ts', from: 'terms.remote += w.remoteFixed + f.pax * airport.remoteBusMin * w.walkPerPaxMin;', to: 'terms.remote += w.remoteFixed;' },
  { name: 'prng: rotation constant 7 -> 8', file: C + 'prng.ts', from: 'rotl(Math.imul(this.s1, 5), 7)', to: 'rotl(Math.imul(this.s1, 5), 8)' },
  { name: 'prng: biased below() (no rejection)', file: C + 'prng.ts', from: 'if (u < limit) return u % n;', to: 'return u % n;' },
  { name: 'sha256: one round constant wrong', file: C + 'sha256.ts', from: '0x428a2f98, 0x71374491', to: '0x428a2f99, 0x71374491' },
  { name: 'canonical: floats allowed', file: C + 'canonical.ts', from: 'if (!Number.isSafeInteger(v))', to: 'if (!Number.isFinite(v))' },
  { name: 'canonical: keys not sorted', file: C + 'canonical.ts', from: 'const keys = Object.keys(v).sort(cmpStr);', to: 'const keys = Object.keys(v);' },
  { name: 'generator: connections depend on day size', file: C + 'gen/day.ts', from: 'window > 180) continue;', to: 'window > 180 + (flights.length % 2) * 30) continue;' },
  { name: 'generator: flight stream keyed by order', file: C + 'gen/day.ts', from: "const r = stream(seed, 'flight', id);", to: "const r = stream(seed, 'flight', String(airport.gates.length + n));" },
  { name: 'generator: R2 offset depends on count', file: C + 'gen/day.ts', from: "const o = stream(seed, 'r2-offset');", to: "const o = stream(seed, 'r2-offset', String(n > 400));" },
  { name: 'scenario: picks k-th flight from a list', file: C + 'gen/scenario.ts', from: "const r = stream(seed, 'disrupt-flight', f.id);", to: "const r = stream(seed, 'disrupt-flight', String(day.flights.indexOf(f) + day.flights.length));" },
  { name: 'disruption: no knock-on to departure', file: C + 'disruptions.ts', from: ': Math.max(f.dep + s.depDelta, arr + minTurn);', to: ': f.dep + s.depDelta;' },
  { name: 'disruption: closures may start in the past', file: C + 'disruptions.ts', from: 'if (!(d.from >= d.at && d.to > d.from)) fail(\'closure needs at <= from < to\');', to: 'if (!(d.to > d.from)) fail(\'closure needs at <= from < to\');' },
  { name: 'tasks: DEP task not clipped to arrival', file: C + 'lookup.ts', from: 'start: Math.max(f.dep - t.depSvcMin, f.arr)', to: 'start: f.dep - t.depSvcMin',
    equivalent: 'validateDay guarantees dep - arr >= minTurn >= depSvc for every type, so the clip never binds' },
  { name: 'validateDay: min-turn invariant not checked', file: C + 'validate.ts', from: 'if (f.dep - f.arr < t.minTurnMin) errs.push', to: 'if (false) errs.push' },
];

const filter = process.argv[2];
const results: { name: string; killed: boolean; by: string }[] = [];
for (const m of MUTANTS.filter((x) => !filter || x.name.includes(filter))) {
  if (m.equivalent) { console.log(`EQUIV     ${m.name}\n          (${m.equivalent})`); continue; }
  const src = readFileSync(m.file, 'utf8');
  if (src.split(m.from).length !== 2) throw new Error(`mutant '${m.name}': pattern must occur exactly once in ${m.file}`);
  writeFileSync(m.file, src.replace(m.from, m.to));
  try {
    const r = spawnSync('pnpm', ['-s', 'vitest', 'run', '--bail=1', '--reporter=dot'], { encoding: 'utf8', timeout: 300_000 });
    const out = r.stdout + r.stderr;
    const failing = /FAIL\s+(\S+)\s+>\s+([^\n]+)/.exec(out);
    const killed = r.status !== 0;
    results.push({ name: m.name, killed, by: killed ? (failing ? `${failing[1]} > ${failing[2]}`.slice(0, 110) : 'nonzero exit') : '' });
    console.log(`${killed ? 'KILLED  ' : 'SURVIVED'}  ${m.name}${killed ? `\n          by ${results.at(-1)!.by}` : ''}`);
  } finally {
    execFileSync('git', ['checkout', '--', m.file]);
  }
}
const survived = results.filter((r) => !r.killed);
console.log(`\n${results.length - survived.length}/${results.length} mutants killed`);
process.exitCode = survived.length ? 1 : 0;
