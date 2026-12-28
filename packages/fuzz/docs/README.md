# Fuzzing with `Fuzz`

`Arbitrary.checkEffect` runs a property on a fixed number of random inputs. `Fuzz` runs the same property for as long
as you let it, and learns: it keeps inputs that made the program do something new, mutates them, and, with a corpus store, saves confirmed
failures so they replay as ordinary tests.

```
seed ─► pick a kept input ─► mutate its random tape ─► generate the value ─► run the property
                                                                                │
  kept inputs ◄── new feedback (spans, causes, observations, scores) ◄──────────┤
                                                                                │
                               failure ─► shrink (same signature) ─► confirm ─► save the shrunk value
```

## When to use it

Use `checkEffect` (or `it.effect.prop`) for laws that random inputs exercise well. Use `Fuzz` when a failure hides
behind conditions that random inputs almost never satisfy together: a magic number, a protocol prefix, a state reached
after a precise sequence of commands, or a fiber interleaving.

The retained tests in [`test/Fuzz.benchmark.test.ts`](../test/Fuzz.benchmark.test.ts) use a parser with a four-byte
magic number. With seed `1`, `checkEffect` passes `100,000` random runs, while `Fuzz.run` finds the magic prefix
within a `400,000`-execution budget at `size: 10`, guided by the parser's existing `Effect.fn` spans.
Run `pnpm --filter @smthrs/fuzz test` to reproduce these assertions; the tests do not measure other seeds or compare
search with span feedback disabled.

## A first run

```ts
import { Arbitrary, Effect, Schema } from "effect"
import { Fuzz } from "@smthrs/fuzz"

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))

const report = yield* Fuzz.run(Arbitrary.schema(Schema.Array(Byte)), (bytes) => parse(bytes).pipe(Effect.as(true)), {
  seed: 1,
  executions: 500_000
})
const diagnostic = Fuzz.formatReport(report)
if (diagnostic !== undefined) console.error(diagnostic)
```

With no explicit budget, `Fuzz.run` uses 10 seconds of wall time, longer than Vitest's default 5-second test timeout.
Use an execution budget as above, or raise the test timeout.

The property contract is the one of `checkEffect`: return `true` (or an Effect of `true`) to pass. Returning anything
else, failing, or **dying** is a finding. Unlike `checkEffect`, a defect raised by the property is a finding (`Died`),
because a crash is what fuzzing looks for. An empty failure cause is a `Died` finding carrying that cause, with the stable
signature `Died:EmptyCause`. A property that ends interrupted, for example because it joined a fiber that it had
interrupted, is an `Interrupted` finding. Interrupting the fuzz run itself still ends the run.

A run stops at the first of `duration` (default 10 seconds when no budget is given), `executions`, `plateau`
(executions without new feedback) and `maxFindings` confirmed distinct signatures (default 1).
`minExecutions` (default 0) is a floor under `duration` and `plateau`: the run goes on until that many exploratory
executions have run. With a fixed `seed`, those are the same executions on every machine, so a time-budgeted gate
always covers them however loaded the host is.

`duration` starts before saved failures replay, so a short one can end before the search begins: set `minExecutions` to
search anyway. It must be positive unless `minExecutions` is set or `executions` is 0. It bounds the time between
evaluations and never cuts one short. Shrinking a finding stops at the end of `duration` or after 20 seconds, whichever
is later. Without a `duration`, only `maxShrinks` bounds shrinking and the result does not depend on the machine's speed.

If every execution is discarded, it returns `Exhausted`; `formatReport` explains that no exploratory evaluation completed.
A zero-execution regression-only run can still return `Passed`.

## What guides the search

| Source         | What it records                                                                                   | Setup                                      |
| -------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `spans`        | `(parent span, span)` for every span started, so `Effect.fn("Bank.withdraw")` is a coverage point | on by default; `feedback: []` turns it off |
| `causes`       | the exit tag, each error `_tag`, each defect constructor                                          | always                                     |
| `observations` | each `Fuzz.observe(label)`                                                                        | call it where reaching a stage matters     |
| scores         | `Fuzz.score(label, value)`, maximized per label                                                   | call it to climb toward a goal             |
| `structural`   | header and tape-length buckets                                                                    | always                                     |
| injected       | any custom `Fuzz.Feedback`                                                                        | `feedback: [...]`                          |

`FuzzV8Coverage` in `@smthrs/testing` is such a source: it reports V8 block coverage on Node.

`Fuzz.observe` and `Fuzz.score` do nothing outside a fuzz execution, so they can stay in production code. A `NaN` score is
ignored.

`stats.features` counts distinct (feature, hit bucket) pairs per source. Observing the same label once in one
execution and twice in another contributes two pairs. A report whose only sources are `structural` and `causes` says
"structural exploration": nothing measured code coverage, and the search explored generator choices blindly.

```ts
// A score turns a needle into a hill: the fuzzer finds n === 777_777_777 in a billion values.
Fuzz.run(wide, (n) => Effect.as(Fuzz.score("closeness", -Math.abs(n - 777_777_777)), n !== 777_777_777))
```

## Findings

Each finding has a `signature`: `ReturnedFalse`, `PropertyError:<name>`, `Died:<name>`, `Deadlock` or `Interrupted`. The name is
the error's or defect's `_tag`, else its constructor name, else its `typeof`. Confirmed findings with the same signature are deduplicated within a run; flaky candidates do not block later confirmed failures. Shrinking uses the
existing Arbitrary shrink trees and accepts a smaller input only if it keeps the signature, so a `Bust` failure never
shrinks into a `Boom`. Tags containing line terminators are preserved in signatures, corpus fixtures and replay tokens.

`finding.replay` is a `fuzz1:` token: the generator tape, the schedule tape and the shrink path. Pass it back to
reproduce the finding:

```ts
Fuzz.run(arbitrary, property, { replay: finding.replay })
// Falsified when the current failure is confirmed, even if its signature changed; Passed only when the input passes.
// A signature change is shown as "Replay expected <original>, got <current>" in formatReport.
// FuzzError("Execution") when replay reaches the execution driver's step limit.
// ReplayMismatch when the tape discards or its shrink path no longer exists (stats.stale: 1).
```

A finding from [`FuzzSimulation`](#fuzzing-interleavings) needs the same `execution` to replay. Without it the schedule is
not read, so an input that passes is a `FuzzError("Configuration")`, never `Passed`:

```ts
Fuzz.run(amounts, conservesMoney, { replay: finding.replay, execution: FuzzSimulation.execution() })
```

Before a finding is reported, its final input is evaluated once more. A finding in `report.findings` failed with the
same signature both times. One that did not is a flaky finding, in `report.flaky`, with both outcomes: `failure` and
`recheck`. A run whose every failure was flaky returns a `Flaky` report, never `Falsified`; `formatReport` marks each
one `FLAKY`. Only confirmed findings count toward `maxFindings`. Confirmation is one immediate recheck: failures that
depend on process history can agree twice and still fail to reproduce later. New flaky candidates are not persisted;
existing fixtures are retained even if their recheck becomes flaky.

## Keeping what it finds

`Fuzz.run` keeps its corpus in memory. To keep failures between runs, give the property a stable identity with
`Fuzz.target` and provide a store:

```ts
const target = Fuzz.target(Schema.Array(Byte), (bytes) => parse(bytes).pipe(Effect.as(true)), {
  id: "container/parse",
  revision: "1"
})
Fuzz.runTarget(target, { duration: "1 minute" }).pipe(Effect.provideService(Fuzz.Corpus, store))
```

A store saves two kinds of entries:

- **Confirmed failures are saved after shrinking and rechecking.** When the target was built from a Schema, the value
  is encoded with `Schema.toCodecJson`, including when `codec: undefined` is forwarded in the options. An explicit
  codec overrides that default. A compatible codec lets it replay independently of generator changes. Pass
  `codec` to `Fuzz.target` to save values of a plain Arbitrary. Before it is saved, the encoded value is decoded and
  evaluated once. The finding is saved as a tape (`saved: "Tape"`) if encoding throws or returns a non-string, or if the
  decoded value does not fail the same way: JSON, for example, loses `-0` and null prototypes. `codecError` and
  `formatReport` explain the fallback.
- **A run that ends while shrinking keeps its best candidate.** When an interruption or an infrastructure error ends the
  run, the smallest failing input so far is saved, marked `unconfirmed`, and its replay token is logged as a warning.
  The run is over, so the decoded value is not evaluated first: use the token if the fixture passes unexpectedly.
- **Inputs are a search cache.** They are generator tapes, tied to `revision`. Change `revision` when the Arbitrary
  changes; saved tapes of another revision are skipped and counted in `stats.stale`. A failure without a codec is also
  a tape, and the report says it will not survive a generator change. An unreadable input is skipped and counted in
  `stats.stale`; an unreadable failure is a `FuzzError("Corpus")`.

Failure file keys now hash the signature plus encoded value (or the revision and final tape/path when no value is
encoded). A later failure with the same signature gets its own file instead of evicting a fixed regression. Existing
signature-only fixture filenames still load; they need not be renamed.

`runTarget` with `executions: 0` only replays saved failures: the regression mode used by test runners. Confirmed saved
failures count toward `maxFindings`, so its default of 1 stops search until the known failure is fixed. Saved failures
that fail with the same signature are one finding, and `finding.fixtures` lists the key of each.
A saved failure that reaches the execution driver's step limit raises `FuzzError("Execution")`; it has not passed,
and its fixture stays in the store.

## `@smthrs/testing/Vitest`

```ts
import { it } from "@smthrs/testing/Vitest"

it.effect.fuzz(
  "parse never dies",
  [Schema.Array(Byte)],
  ([bytes]) =>
    parse(bytes).pipe(Effect.catchTag(["NotAContainer", "TooShort"], () => Effect.succeed(0)), Effect.as(true))
)
```

A plain `vitest run` replays every saved failure of the test, which must now pass, then checks 100 random inputs like
`it.effect.prop`. It writes nothing. The smoke check uses a fresh random seed; options in `fuzz` other than `execution` apply only to
sessions. Per-evaluation test-service construction adds overhead compared with `Fuzz.run`.

A fuzz session searches and saves:

```sh
EFFECT_FUZZ="parse never dies" EFFECT_FUZZ_DURATION="60 seconds" EFFECT_FUZZ_SEED=1 vitest run container.test.ts
```

`EFFECT_FUZZ` selects tests whose bare test name (without enclosing `describe` names) contains it, or every fuzz test when it is `1`. `EFFECT_FUZZ_EXECUTIONS` bounds
the session by executions instead. A session raises the test timeout to the duration plus 30 seconds. A finding fails
the test with the shrunk input, the signature and the replay token, and, when confirmed, is saved to
`__fuzz__/<test file>/<test name>-<hash>/<key>` beside the test file: commit that directory. The directory name is the
test name with punctuation replaced by `-`, then 16 hex digits of a SHA-256 of the full id, so `parse: x` and `parse x`
avoid the sanitization collisions of the readable prefix alone. Search inputs go to `node_modules/.cache/effect-fuzz`.

After the fix, the plain run prints `Replayed 1 saved failure(s) of Container > parse never dies` and passes. The test
in [`packages/testing/test/fuzz-example.test.ts`](../../testing/test/fuzz-example.test.ts) exercises this workflow,
with its saved failure committed.

`it.fuzz` is the synchronous form. Options: `id` (default: the test's full name), `revision` (default `"1"`), `fuzz`
(search options for sessions), and the usual Vitest options.

`fuzz.execution` also applies to plain runs: saved failures replay under the same driver, and the random check runs
100 executions under it instead of `checkEffect`. Under `it.effect.fuzz`, the driver owns `Clock` and `Scheduler` for
each evaluation; the other test services (`TestConsole`, the scope) are still provided. So with
`fuzz: { execution: FuzzSimulation.execution() }`, `Effect.sleep` and `Effect.timeout` run in virtual time, not on the
`TestClock`.

## Fuzzing interleavings

`FuzzSimulation.execution()` from `@smthrs/fuzz` makes fiber scheduling part of the input:

```ts
import { FuzzSimulation } from "@smthrs/fuzz"

Fuzz.run(amounts, conservesMoney, { execution: FuzzSimulation.execution(), executions: 10_000 })
```

Each execution runs in a fresh closed world. Queued tasks keep the scheduler's documented order (priority, then FIFO);
a second tape decides how many run-loop operations each fiber slice may take before the runtime preempts it. Word 0
means the ordinary slice, so shrinking a schedule zeroes words until the failing interleaving is as cooperative as
the shrink budget permits. `Effect.sleep`, `Clock` and timeouts run on a virtual clock that jumps to the next timer when nothing is
runnable. Effect's `Random`, which `Schedule.jittered` uses, is seeded from the schedule tape. A program with nothing runnable, no pending timer and an unfinished property is a `Deadlock` finding.

[`test/FuzzSimulation.test.ts`](../test/FuzzSimulation.test.ts) has two withdrawals that read a balance, check it,
and write it back. With seed `1`, `checkEffect` passes `10,000` runs: the default scheduler runs each withdrawal to
completion. Under the simulation, `Fuzz.run` finds the lost update within a `10,000`-execution budget and shrinks it
to amounts `[1, 1]` with at most two nonzero schedule words. The test replays its token `1,000` times, asserting the same
interleaving each time, with both withdrawals reading the initial balance:

```
A reads 100 | B reads 100
```

The world is closed: real I/O, native timers, `Date.now`, `Math.random` and promises from outside Effect escape it.

A schedule word counts the operations of Effect's run loop, so a token or fixture that depends on an interleaving is tied
to the Effect version that recorded it. After an Effect upgrade, search again for the races you fixed.

Virtual time is kept in integer nanoseconds, so `Effect.sleep("500 micros")` advances `Clock.currentTimeNanos` by
exactly 500,000. `currentTimeMillis` is whole milliseconds, like `Date.now`. A negative sleep behaves like a zero
sleep and cannot move either clock backwards.

The simulation limits must be safe integers. A negative `maxSteps` or a `maxOpsBeforeYield` below 3 produces an
`Execution` error when evaluation starts. `maxSteps` (default 100,000) counts both
dispatched tasks and timer wakes, so a loop of sleeps ends as a discard during search. `stats.limited` counts those
discards: a program that never ends is not a finding and shows up only there. A step-limited token replay
or saved failure is an `Execution` error; a limited confirmation recheck makes the finding flaky.
A long evaluation yields the fuzz fiber every
4,096 steps, so interrupting the run stops it. After every evaluation, including one that completes, the driver
interrupts each fiber still alive in the world (a deadlocked or step-limited root, and fibers that outlive the root, such
as `Effect.forkDetach` forks) and runs their finalizers inside the world with another `maxSteps`. Cleanup that exceeds
that budget is a `FuzzError("Execution")` naming `maxSteps`; cleanup that deadlocks, including an uninterruptible
suspended fiber, is also an `Execution` error. The error identifies incomplete cleanup; a suspended fiber cannot be forced to release
resources. It is not reported as a successful cleanup or an ordinary finding.

## Determinism and its limits

With the same seed, generator, property, feedback, execution driver and empty or identical ordered corpus, the
fuzzer makes the same choices at execution `k`. Saved inputs replay before fresh search and consume execution numbers,
so different local caches can diverge immediately. `duration` only decides how many executions happen. A property that reads `Date.now`, `Math.random`, real I/O or
shared mutable state breaks this, exactly as it breaks `checkEffect` replay.

Do not mutate the input. The engine evaluates the same value again to shrink and to confirm a finding, and a generated
value shares parts with its shrink candidates, so a property that sorts its input array in place changes the next
candidate. Copy first: `(xs) => isSorted(mySort([...xs]))`. Build mutable fixtures inside the property. A property
that breaks this can show up as a flaky finding; one recheck does not detect every violation.

## Design notes

- **The input is the random tape.** Every generator draws its randomness through one `GenerationRandom`. Fuzzing
  replaces it with a tape of 32-bit words and mutates the words (random, boundary values, arithmetic, bit flips, block
  zero/delete/insert/duplicate, splices) and the header (`size`, numeric bias, null-prototype records). Changing a
  union's choice word reinterprets the rest of the tape, which is a structural mutation for free. Words past the end of
  a tape are a pure function of the tape key and position, so `flatMap` checkpoints and lazy shrink pulls replay.
- **No second generator model.** Every Arbitrary is fuzzable unchanged, including `map`, `filter`, `filterMap`,
  `flatMap`, recursion and records. A test pins that the same tape gives the same value with and without shrink trees.
- **Energy follows rarity.** A parent is chosen by the rarity of the rarest feature it owns (AFL++'s "fast" schedule);
  the best entry for each score has top energy. When spans, observations or an injected provider produced features,
  only theirs give energy: structural features keep adding diverse inputs, but must not starve the entry at the
  frontier of the program. One in four parents is uniform, one in
  eight inputs is fresh.
- **Infrastructure errors are not findings.** A dying generator, feedback source, store or execution driver is a
  `FuzzError`, as are decode errors and codec-id mismatches. Value-encoding errors retain the finding as a tape. An error
  during the search names the seed and the execution, and carries the token that reproduces it (`replay`) and the
  failures confirmed before it (`findings`).
- **`checkEffect` is untouched.** `Fuzz` lives in its own module with its own evaluation and shrink walk, so ordinary
  property checks pay nothing.
- **Corpus files are text, version 2.** Both LF and CRLF line endings are accepted. Free-text fields
  (`revision`, `signature`, `codec`, `value`) are JSON string
  literals, so a codec value with newlines stays in its field. Each field appears once; `null-prototype` is `true` or
  `false`; `bias` is 2 to 6. Version 1 files, which wrote those fields raw, still load.
- **Left out on purpose:** per-execution timeouts (cooperative interruption cannot stop synchronous code), tape-level
  shrinking of values (the shrink trees already do it), corpus merge and minimization, parallel executions inside one
  run, and comparison-operand feedback.
