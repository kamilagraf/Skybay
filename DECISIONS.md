# Design decisions

Newest last. Each entry gives the decision and the reason. Change a decision by adding a new entry that supersedes it, not by editing history.

## Session 1: foundation (2026-12-15)

**D1. Toolchain: Node 22.21.1 (nvm), pnpm 10.34.10 (corepack), TypeScript run directly.**
- The nvm default stays at Node 20, which has no `node:sqlite`. `.nvmrc` and `engines` pin 22.
- Node ≥ 22.18 strips types natively, so there is no build step and no `tsx`. The cost is that only erasable syntax is allowed: no enums, no parameter properties, `.ts` import suffixes. `tsconfig` enforces this with `erasableSyntaxOnly`.
- Workspace packages export `./src/index.ts`. pnpm symlinks resolve to real paths outside `node_modules`, so stripping applies to them too (verified).
- Superseded only if a dependency forces a build.

**D2. A "flight" is one aircraft visit (arrival plus departure).** "400 flights" means about 400 visits. Summaries also print movements (arrivals + departures), about 760 for a standard day.

**D3. Time is integer minutes, and occupancy is half-open `[arr, dep)`.**
- Times may exceed 1440 (late departures).
- An aircraft on stand at day start has `arrNo: null` and `arr: 0`. A night-stop has `depNo: null` and occupies its stand until `NIGHT_END` = 1800 (06:00 next day). D24 supersedes the original `dep: 1440`.
- These edge cases make overnight stand occupancy real, which is part of the morning-peak pressure.

**D4. The rules live in `rules.ts`, and the checker is a naive loop over them.**
- The checker is O(n²) over flight pairs and task pairs, with no indexes. On a standard day it takes about 20 ms, which is fast enough to run after every repair.
- Planners may build fast structures, but they must call `rules.ts`.
- Equivalence is proved by **property tests** (`agreement.test.ts`): on 3,000 random plans for small airports and 300 for standard ones, fast and naive must give the same answer, and both "yes" and "no" must be common so the test can't pass vacuously.
- This replaces the lint idea, which you rejected as fragile. A cheap hygiene test still bans `Math.random`, `Date.now`, `new Date(`, `performance.now` and `localeCompare` from core source.

**D5. Overflow apron and standby crew pool.**
- `OVF` is one gate with unlimited capacity: any size, any zone, never closes. `STANDBY` is one crew with unlimited capacity: all skills, any time, never absent.
- Consequences:
  - Every day and every disruption scenario has a legal plan.
  - Leaving a flight or task unassigned is always a violation.
  - Repair always has a legal answer.
- Cost: overflow is 20,000 + 40 per pax per visit; standby is 3,000 per task.
- Use is loud. `gen` prints a provable lower bound on overflow, and `check`, `score` and `fixture` print overflow and standby counts. `!!!` marks any non-zero use.

**D6. Crew work is per task, ARR and DEP, never merged.**
- Task ids are `F0212/ARR` and `F0212/DEP`, stable under delays and swaps.
- If a short turn makes the two windows overlap, the same crew may do both: tasks of the same flight never conflict for one crew. Different crews may also split them.
- Merging into a single "TURN" task was rejected: task identity would then change under disruptions and break the crew diffs.

**D7. Crew skill depends on the gate.**
- Remote and overflow stands need `REMOTE` (bus and stairs operations) on top of the aircraft's skill (`NARROW`, `WIDE` or `SUPER`).
- Gate and crew assignment are therefore coupled. Moving a flight remote can break its crew assignment. This is a realistic, hard trade-off for repair.

**D8. Shifts include depot travel.** A crew must drive from the depot to the first gate after shift start, and back before shift end. Chaining two tasks requires `end1 + travel(g1, g2) ≤ start2`.

**D9. Adjacency rules are `{a, b, ifAtLeast, thenAtMost}`.**
- The condition "a holds size ≥ X while b holds size > Y" is symmetric in effect, so one rule per physical constraint is enough. The checker evaluates it whichever flight is "first".
- The gate buffer applies to adjacency too.
- The generator emits three types:
  - MARS: a parent wide stand and two narrow sub-stands, mutually exclusive.
  - Wingspan: a wide-body at 05 limits 06 to regional.
  - Super: an A380 at C05 or D05 blocks 04 entirely.

**D10. The closure-vs-frozen collision: work in progress is finished (grandfathering).**
- The conflict: a stand closes while an aircraft is parked on it. Without towing (D13) the aircraft can't move (frozen), yet "nothing may use a closed stand" would make every plan illegal. Two hard rules collide.
- The rule:
  - A closure `[from, to)` blocks a flight only if the flight arrives at or after `from`.
  - An aircraft parked before the closure starts (`arr < from`) stays legally until it departs, which reflects reality: the jet bridge breaks, passengers board by stairs or bus.
  - Newcomers are blocked.
- Crew absence works the same way: a task that started before the absence (`start < from`) is completed, and later tasks are blocked.
- This is consistent only because disruptions can't rewrite the past. `applyDisruptions` rejects closures and absences with `from < at`. Without that, an aircraft that arrived between `from` and `at` would be frozen on a closed stand with no legal plan.
- Open question: should a grandfathered aircraft cost something ("degraded service")? It currently costs nothing extra.

**D11. Frozen rules live in the checker (`checkRepair`).** Relative to the previous plan and `now`:
- an aircraft with `arr ≤ now` keeps its stand;
- a task with `start ≤ now` keeps its crew.

Both use the effective (post-disruption) times.

**D12. Disruption semantics.**
- Disruptions are applied and validated in `(at, id)` order:
  - `ARR_DELAY` (negative delta = early), `AIRCRAFT_SWAP` and `CANCEL` must be known before the arrival.
  - `DEP_DELAY` must be known before the departure, and its delta must be > 0.
  - An early arrival can't land in the past.
- Knock-on rule: `dep' = max(dep + depDelta, arr' + minTurn(type'))`.
- A swap scales local pax by the seat ratio (floored). Connection pax are unchanged.
- A cancellation removes the flight and its connections. A plan that still lists it gets `UNKNOWN_REF`, so repair must drop it.
- `upTo` gives the day as known at a moment, which is what repair at `now` will use.

**D13. No towing in v1.** An aircraft uses one stand for its whole visit. Towing (moving a long-staying aircraft to a remote stand mid-visit) is the natural extension after session 4. It would split a flight into occupancy segments.

**D14. Score in integer passenger-minutes, with a per-term breakdown** (weights in PROJECT.md).
- Gate changes are weighted heavily: about 3,150 for a 150-pax narrow-body. That is more than the walking saved by most single moves, so a churny repair loses. It still allows moving one flight to save a connection bank.
- Missed connections are soft, not checker violations: they are bad but legal.
- Hand-computed tests (`tiny.test.ts`) cover one remote stand, one missed connection, one tight connection, one gate change (early and late), one crew change, overflow and standby. Change a weight and those tests must be re-derived on paper.

**D15. Randomness: xoshiro128** on 32-bit integers, seeded per identity from our own SHA-256.**
- `stream(seed, ...path)` hashes `"skybay-v1\0seed\0path…"`.
- SHA-256 is implemented in core so hashing is synchronous and identical in the browser (`crypto.subtle` is async). It is tested against the FIPS known answers and against `node:crypto` on random inputs.
- PRNG known answers come from an independent Python implementation.
- `below(n)` uses rejection sampling (unbiased). No floats are drawn.

**D16. Quasi-random stratification of flight category and arrival hour (R2 / Kronecker sequence).**
- With independent per-flight draws, peak ground demand varied a lot between seeds (p90 54, max 59 against 52 stands), and about 34% of seeds provably needed overflow.
- Flight *n* now takes its category and hour from the point `(frac(o1 + n·a1), frac(o2 + n·a2))`, computed in 32-bit integer arithmetic, with seed-derived offsets.
- It still depends only on `(seed, n)`, so the stability guarantee holds. Everything else (minute, turn time, type within category, pax) still comes from the flight's own stream.

**D17. Generator targets, as measured over 200 seeds on the standard preset.**
- **Overflow rarely needed:** the provable-overflow lower bound is 0 on 93% of days. It is 1–3 on most of the rest and 7 on one day, which the summary flags loudly.
- **Peak ground demand:** p50 46, p90 51, max 59, against 40 simultaneously usable contact stands and 52 non-overflow stands.
- **The international wide-body crunch is real:** on most days, INTL wide-bodies exceed INTL-capable wide contact stands for 1–5 hours, so some must go remote or take a MARS parent and give up two narrow slots.
- Tests pin a weaker version: ≥ 85% of 60 seeds need no provable overflow, and ≥ 50% have a wide INTL over-contact period.
- The witness fixture still averages about 18 overflow visits per day. It is a crude first-fit and not a planner; the gap between it and the lower bound is the planner's job.

**D18. Canonical JSON.**
- Keys are sorted by code unit. Arrays keep their order, and every hashed array is kept sorted by id.
- Only safe integers, strings, booleans, null, arrays and plain objects are allowed. Anything else throws.
- The hash is SHA-256 of the UTF-8 bytes.
- Golden hashes for seed 42 are pinned in tests.

**D19. Store: content-addressed SQLite.**
- `objects(hash, kind, json)` plus `refs(name, hash)`.
- Every `get` re-hashes the stored bytes and re-canonicalizes the parsed value, so a round trip is proved on every read and corruption is detected.
- The interface has 6 methods, so swapping SQLite out is small.

**D20. fast-check runs from a pinned seed** (`vitest.setup.ts`), so test runs are reproducible like everything else. `FC_SEED=random` or `FC_SEED=<n>` explores, and failures print the seed.

**D21. Benchmarks on a machine with mixed core types.**
- macOS has no API for pinning a process to performance cores: no `taskset`, and thread affinity is only a hint that Apple Silicon ignores.
- What we can control:
  - never run benchmarks under `taskpolicy -b` or at background QoS, both of which clamp to efficiency cores;
  - cap worker threads at **5**, the number of performance cores here (`hw.perflevel0.physicalcpu`);
  - report the median of repeated runs together with the machine description.
- This is recorded now and applied in session 8.

**D22. Layout.** As proposed, plus three files in core: `rules.ts` (the rules), `feasibility.ts` (fast books) and `fixtures.ts` (test-only plan builders, clearly labelled). The `small` preset has one pier (a narrow stand, a MARS group, a wide stand with a wingspan limit) plus 2 remote stands, 24 flights, 8 crews and no A380. It is meant for the exact solver in session 2.

**D23. Remote stands and the overflow apron serve both zones** (buses can go to either side of passport control). The overflow apron counts as remote for crew skills.

**D24. Night-stops occupy until `NIGHT_END` (1800), not 1440.** This supersedes part of D3.
- `validateDay` (D25) found night-stops arriving at 23:55 that "occupied" their stand for 5 minutes, below minimum turn.
- It also exposed a real modelling bug. A departure delayed past midnight and a night-stop could share a stand without a conflict, because the night-stop's interval ended at 1440 while both aircraft are physically there after midnight.
- Night-stops now hold the stand past any same-day departure. The knock-on rule keeps `dep ≥ arr + minTurn` for them too.
- Golden day hash for seed 42 updated to `48b1c645…`, for this reason. Generator statistics are unchanged (re-measured over 200 seeds).

**D25. `validateDay`: explicit structural invariants of a day.**
- The invariants: ids sorted and unique, known types, integers, originating `arr = 0`, night-stop `dep ≥ NIGHT_END`, every visit at least one minimum turn, connections reference real flights, exactly one `STANDBY` crew.
- Generated and disrupted days are tested against it.
- It makes the crew-task clipping in `deriveTasks` provably inactive (`minTurn ≥ arrSvc, depSvc` for every type). The mutation check therefore lists that mutant as *equivalent*, not killed.

**D26. Test oracles never ask `rules.ts` for the expected answer.**
- The first mutation run (33/37 killed) showed why. The `CREW_SKILL` property test computed its expectation with `rules.requiredSkills`, so a bug there (remote work needing no `REMOTE` skill) passed both code and test.
- Property-test oracles are now written out independently, and hand tests pin the boundaries the mutants found unguarded: slack exactly 15, and `below()` rejection sampling via known answers.
- `scripts/mutants.ts` is the standing check. Every listed deliberate bug must make the suite fail, except mutants marked `equivalent` with a stated reason.

**D27. A plan records `asOf`: the information it was made with.**
- `Plan.asOf` is the minute up to which scenario disruptions were known (null = all, or no scenario). `check` and `score` default to that view, and `--upto all` or `--upto HH:MM` evaluates the plan against later reality.
- Found during the CLI demo. A plan built at 10:00 was being checked against the whole day's disruptions and reported 98 violations it couldn't have known about.
- Repair needs this distinction everywhere: the plan in force, the information at `now`, and the reality that comes later.
- Times on the next day print as `06:00+1`.

### Open questions

- A cost for grandfathered aircraft on a closed stand (D10)?
- Should a gate change count passengers touching the flight (local + transfer, current choice) or only local?
- Crew breaks and maximum continuous work: deferred to session 5.
- The witness fixture is weak. When a real planner exists, re-measure how often a good plan needs overflow, and retune the generator if that differs much from the lower bound.
