import { genWorld, summarize, noDisruptions, fixtures, score } from '@skybay/core';
const N = Number(process.argv[2] ?? 200);
const lbHist = new Map<number, number>(); let wo = 0, sb = 0; const peaks: number[] = [];
for (let s = 1; s <= N; s++) {
  const w = genWorld(String(s)); const sum = summarize(w.airport, w.day);
  const lb = Math.max(...sum.pressure.map(p => p.overflowLowerBound));
  lbHist.set(lb, (lbHist.get(lb) ?? 0) + 1); peaks.push(sum.pressure[0]!.peakDemand);
  const sc = score(w.airport, noDisruptions(w.day), fixtures.witnessPlan(w.airport, noDisruptions(w.day), w.dayHash));
  wo += sc.counts.overflow; sb += sc.counts.standbyTasks;
}
peaks.sort((a,b)=>a-b);
console.log('provable-overflow lower bound histogram:', [...lbHist.entries()].sort((a,b)=>a[0]-b[0]).map(([k,v])=>`${k}:${v}`).join(' '));
console.log(`peak ground demand p50=${peaks[N>>1]} p90=${peaks[Math.floor(N*0.9)]} max=${peaks[N-1]}; witness avg overflow=${(wo/N).toFixed(1)} avg standby tasks=${(sb/N).toFixed(1)}`);
