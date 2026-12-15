# Skybay

Skybay plans a day at a busy airport and keeps that plan working when things go wrong.

It generates an airport with 60 stands, about 400 aircraft visits a day and about 110 ground crews. Each flight gets a stand and each crew task gets a crew. When the day is disrupted (delays, gate closures, sick crews, aircraft swaps, cancellations), Skybay repairs the plan **with as few changes as possible**, and every change can be checked and explained.

> **Status:** milestone 1 (foundation) is done. It covers the airport and day model, a seeded generator, disruptions, an independent checker, scoring, SQLite storage and a CLI. The planners come next (see the [roadmap](#roadmap)).

## Principles

- **Deterministic.** The same seed and the same disruptions always produce the same day, byte for byte, verified by SHA-256.
- **Integers only.** Times are minutes from midnight, and costs are integer passenger-minutes.
- **Pure core.** All logic is free of I/O. Storage and the CLI live at the edges.
- **One definition of "valid".** An independent checker is the only judge of a legal plan. Fast planner checks must agree with it, and property tests enforce that.
- **Stable randomness.** Adding a flight or crew never changes anything else in the day.

## Requirements

- Node **22.18 or later**. The repo pins 22.21.1 in `.nvmrc`. TypeScript runs directly, with no build step.
- pnpm, via corepack.

## Quick start

```sh
nvm use
corepack enable pnpm
pnpm install

pnpm test                                   # full test suite
pnpm skybay gen --seed 42                   # generate a day; prints a summary and hashes
pnpm skybay disrupt --day day:standard:42 --seed 7
pnpm skybay fixture witness --day day:standard:42 --name w
pnpm skybay check --plan w                  # exit 0 = valid, 1 = violations
pnpm skybay score --plan w
```

Data is stored in `./skybay.db`; use `--db <path>` to change it. Run `pnpm skybay help` for every command.

## Example output

```
day      400 flights (aircraft visits) = 758 movements (382 arrivals + 376 departures)
Gate pressure: peak aircraft on the ground vs simultaneously usable stands
  class       peak     at  contact  remote  ≥90% contact  > contact  provable overflow
  any size      44  08:25       40      12       226 min     27 min                  0
  wide+ INTL     8  08:05        6       5        93 min     73 min                  0
Overflow: none provably required (a good plan should use 0 overflow on this day)
day     48b1c645454e91b9d0a8a77986a1e7d8dfc0f21c7f2ea03bc1d18ac1cd96bec7
```

## Layout

| Path | What it holds |
|---|---|
| `packages/core` | Model, legality rules, checker, score, disruptions, generators, PRNG, SHA-256, canonical JSON |
| `packages/store` | SQLite persistence (`node:sqlite`); content-addressed and hash-verified on every read |
| `apps/cli` | The `skybay` command |
| `scripts/` | Mutation check (`mutants.ts`) and generator statistics (`overflow-stats.ts`) |

## Testing

- `pnpm test` runs unit tests, hand-computed score tests and fast-check property tests. fast-check uses a fixed seed; set `FC_SEED=random` to explore new cases.
- `node scripts/mutants.ts` plants 37 deliberate bugs one at a time and confirms that every one makes the suite fail.

## Roadmap

1. ✅ Model, generator, checker, store, CLI
2. Exact solver for small airports (the judge)
3. Fast morning planner
4. Minimal-change repair after disruptions
5. Crew planning
6. "Why did my gate change?" explanations
7. Browser timeline view
8. Long verification runs and benchmarks

## Documentation

- [PROJECT.md](PROJECT.md): vision, rules, architecture, model and score.
- [DECISIONS.md](DECISIONS.md): every design decision, with its reason.

## Licence

[MIT](LICENSE) © 2026 Kamila Graf
