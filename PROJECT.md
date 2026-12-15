# Skybay

Skybay plans a day at a busy, generated airport and keeps the plan working when things go wrong.

- **Morning plan.** About 400 aircraft visits ("flights") a day, about 60 stands (contact gates of different sizes, MARS stands, remote stands reached by bus) and about 110 ground crews with shifts and skills. Every flight gets a stand for its whole visit, and every crew task gets a crew.
- **Repair.** Then the day happens: late and early arrivals, departure holds, gate closures, sick crews, aircraft swaps and cancellations. Skybay repairs the plan in seconds and **changes as little as possible**. A repair that moves 30 flights to absorb one delay is a bad repair, even if the result is "optimal" on paper.
- **Explanations.** Every change can be explained: "flight F0212 moved from C03 to R09 because F0118 landed 40 min late and needed the only free wide-body stand."

The center of the project is repair: fixing a plan people are already following, with minimal disruption, fast, and provably conflict-free.

## Targets

1. An independent checker finds **zero conflicts** across 1,000 generated days full of disruptions.
2. On small airports, morning plans are **within 10%** of the best plan an exact solver finds.
3. A repair takes **under 2 s** and moves far fewer flights than re-planning from scratch.
4. **Same seed and same disruptions give the same day**, checked by hash.
5. **Every change in a repair can be explained.**

## Non-negotiable rules

1. **Determinism everywhere.**
   - No `Math.random`, `Date.now` or `new Date()` in core; a test enforces this.
   - The PRNG is our own, seeded and passed explicitly.
   - Every tie is broken by a stable id, using code-unit string order (never locale-aware).
   - Output never depends on Map or Set iteration order; output order always comes from sorted arrays.
2. **Integer time and costs.**
   - Times are integer minutes from 00:00 of the operating day.
   - Costs and scores are integers.
   - Division goes through `idiv` and `idivCeil`, which are exact.
   - The canonical serializer throws on any non-integer number.
3. **Pure core.** Planning, repair and checking are functions from inputs to outputs. SQLite, the CLI and (later) the browser live at the edges.
4. **Everything checkable.** Canonical JSON plus SHA-256 for any state worth comparing.
5. **One definition of "valid".**
   - The rules live once, in `packages/core/src/rules.ts`.
   - The naive checker (`check.ts`) is the definition of a legal plan.
   - Fast structures used by planners must call the same predicates, and `test/agreement.test.ts` must prove they agree with the checker.
6. **Stable randomness.**
   - Everything generated draws from `stream(seed, kind, id)`: SHA-256 of the identity seeds a xoshiro128** generator.
   - Adding a flight, gate or crew never changes any other one. Tests check this.

## Architecture

```
packages/core       pure TypeScript, no I/O
  src/model.ts        the data model (all types)
  src/rules.ts        THE legality predicates (only place rules are written)
  src/check.ts        naive independent checker, checkRepair (frozen rules), diffPlans
  src/feasibility.ts  fast incremental GateBook / CrewBook (calls rules.ts; agreement-tested)
  src/score.ts        integer score with per-term breakdown and counts
  src/disruptions.ts  applyDisruptions(airport, day, scenario, upTo) -> EffectiveDay
  src/lookup.ts       id lookups, deriveTasks (tasks are derived, never stored)
  src/summary.ts      day statistics, gate pressure, provable overflow lower bound
  src/gen/            airport, day and scenario generators
  src/prng.ts, sha256.ts, canonical.ts, intmath.ts
  src/fixtures.ts     TEST FIXTURES: witness (crude legal plan), random/perturbed plans
packages/store      node:sqlite, content-addressed (hash -> canonical JSON), verify on read
apps/cli            `skybay` command (I/O edge only)
later: packages/planner (exact solver, morning planner, repair), apps/web (Vite timeline)
```

### Model essentials

Full definitions are in `packages/core/src/model.ts`. Reasons for each choice are in DECISIONS.md.

**Flights**
- A **flight** is one aircraft visit, occupying its stand over `[arr, dep)`. Movements = arrivals + departures.
- Aircraft that start the day on stand have `arrNo: null` and `arr: 0`. Night-stops have `depNo: null` and `dep: 1440`.

**Stands**
- A **gate** has a kind (`CONTACT`, `REMOTE` or `OVERFLOW`), a `maxSize` (1 regional to 4 super), zones (`DOM`, `INTL` or both), a position and a walk time.
- Distances are explicit integer matrices: `paxWalk` and `crewTravel` between gates, and `crewDepot` from the depot to each gate.
- **Adjacency rules** `{a, b, ifAtLeast, thenAtMost}` read: "while `a` holds size ≥ X, `b` may hold at most size Y (0 = nothing)". They express MARS stands (a wide parent vs two narrow sub-stands) and wingspan limits.
- A 10-minute gate buffer applies to sharing a stand and to adjacency.

**Crews**
- **Crew tasks** are derived per flight: `F…/ARR` = `[arr, arr+arrSvc)` and `F…/DEP` = `[dep-depSvc, dep)`. Ids are stable under every disruption.
- Crews need the aircraft's skill, plus `REMOTE` when the flight is on a remote stand or the overflow apron. So gate choice constrains crew choice.
- Shifts include driving from the depot and back. Chaining two tasks includes driving between their gates.

**Escape hatches**
- The **overflow apron** (`OVF`) and the **standby crew pool** (`STANDBY`) have unlimited capacity and are very expensive. Every day is therefore feasible, and leaving anything unassigned is always a violation.
- Any use of overflow or standby is counted and printed loudly.

**Disruptions and repair**
- **Disruptions** are data. Each one is known at time `at`. `applyDisruptions` validates them and applies them in `(at, id)` order.
- Knock-on rule: `dep' = max(dep + depDelta, arr' + minTurn(type'))`.
- **Frozen rules** (in `checkRepair`): an aircraft with `arr ≤ now` cannot change gate, and a task with `start ≤ now` cannot change crew.
- **Grandfathering**: when a stand closes or a crew goes absent, work already in progress is finished. An aircraft parked before the closure stays legally; newcomers are blocked.

## Score (lower is better), in passenger-minutes

| Term | Cost |
|---|---|
| walk | local pax × gate walk minutes |
| remote | 400 per visit + pax × 12 bus minutes |
| overflow | 20,000 per visit + pax × 40 |
| standby | 3,000 per task |
| transferWalk | transfer pax × gate-to-gate minutes |
| tightConnection | transfer pax × 5 × (15 − slack), when 0 ≤ slack < 15 |
| missedConnection | transfer pax × 180, when slack < 0 (soft, not a checker violation) |
| gateChange (repair) | (150 + 20 × pax touching the flight), ×2 within 60 min of its next event |
| crewChange (repair) | 100 per task, ×2 within 60 min of the task start |

Here, slack = dep(to) − arr(from) − walk − MCT (25 min). The weights live in `DEFAULT_WEIGHTS`. Hand-computed tests in `test/tiny.test.ts` pin them.

## Working on it

```sh
nvm use                       # Node 22.21.1 (.nvmrc); TypeScript runs directly, no build step
corepack enable pnpm && pnpm install
pnpm test                     # vitest; fast-check seed pinned (FC_SEED=random to explore)
pnpm typecheck
pnpm skybay gen --seed 42     # summary + hashes, stored in ./skybay.db
pnpm skybay disrupt --day day:standard:42 --seed 7
pnpm skybay fixture witness --day day:standard:42 --scenario <hash> --name w
pnpm skybay check --plan w    # exit 0 valid, 1 violations, 2 usage error
pnpm skybay score --plan w
node scripts/mutants.ts       # mutation check: every deliberate bug must be caught
node scripts/overflow-stats.ts 200   # generator pressure over many seeds
```

Golden hashes for seed 42 are pinned in `packages/core/test/gen.test.ts`. Change them only on purpose, and record why in DECISIONS.md.

Milestone bundles go to `bundles/skybay-<milestone>.bundle` (gitignored). Restore with `git clone skybay-m1.bundle skybay`.

## Session plan and status

1. ✅ Airport model, day generator, independent checker, disruptions, score, store, CLI (milestone m1)
2. Slow exact solver for small airports, as the judge
3. Fast morning planner
4. Repair after disruptions with minimal change (the hardest part)
5. Ground crews and shifts (the model and checker are already in place; the planning side is the work)
6. "Why did my gate change?"
7. Browser timeline view (Vite; Playwright can use the installed Chrome via `channel: 'chrome'`)
8. Long verification run and benchmarks
