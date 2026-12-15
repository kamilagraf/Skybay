// Tuning probe: generator pressure + witness quality across seeds.
import { genWorld, summarize, noDisruptions, fixtures, check, score } from '@skybay/core';
const seeds = process.argv.slice(2).length ? process.argv.slice(2) : ['1','2','3','4','5','6','7','8'];
for (const s of seeds) {
  const t0 = performance.now();
  const w = genWorld(s);
  const t1 = performance.now();
  const sum = summarize(w.airport, w.day);
  const eff = noDisruptions(w.day);
  const p = fixtures.witnessPlan(w.airport, eff, w.dayHash);
  const t2 = performance.now();
  const v = check(w.airport, eff, p);
  const t3 = performance.now();
  const sc = score(w.airport, eff, p);
  const pr = sum.pressure.map(x => `${x.label}:${x.peakDemand}/${x.contactCap}+${x.remoteCap} tight=${x.minutesTight} over=${x.minutesOverContact} lb=${x.overflowLowerBound}`).join(' | ');
  console.log(`seed ${s} gen=${(t1-t0)|0}ms witness=${(t2-t1)|0}ms check=${(t3-t2)|0}ms viol=${v.length} conns=${sum.connections}`);
  console.log(`  ${pr}`);
  console.log(`  witness: contact=${sc.counts.contact} remote=${sc.counts.remote} OVERFLOW=${sc.counts.overflow} standby=${sc.counts.standbyTasks} missed=${sc.counts.missedConnections} score=${sc.total} crewPeak=${sum.crewPeakTasks}@${sum.crewPeakAt} onShift=${sum.crewsOnShiftAtPeak}`);
}
