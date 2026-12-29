---
title: "API reference"
description: "Every public export of @smthrs/scorers: the scorer declaration contract, the sampling vocabulary, the durable store, the runners, and the eight stable failure codes."
---

`@smthrs/scorers` declares scorers, attaches them to target flows, decides
replay-stable sampling, and persists the resulting observations. It does not
decide what to score or when: [`@smthrs/evals`](/api/evals) does that.

The root entry point re-exports every module as a namespace. Each module named
in the export map is also importable directly as `@smthrs/scorers/<Module>`.
The `internal/*`, `migrations/*`, and nested `*/index` subpaths are blocked and
the map lists no `Migrations` subpath, so the five migrations are reachable
only through the root `Migrations` namespace. For the import forms, see
[Installation](./installation.md#import-forms).

Every export is listed once in the contract table at the end of this page,
and once with its kind and a one-line summary in
[Exported members](./exports.md).

```typescript
import { Scorer, ScoreStore, Scoring, SqlScoreStore } from "@smthrs/scorers"
import { Effect } from "effect"

const quality = Scorer.make({
  id: "my-package/scorers/quality",
  version: "1",
  name: "quality",
  score: ({ output }) => Effect.succeed({ score: output === "expected" ? 1 : 0 })
})

const program = Effect.gen(function*() {
  return yield* Scoring.runBatch([{
    identity: Scoring.jobIdentity(["run-1", "step-7", quality.scorerKey]),
    observation: { targetStepKey: "step-7", scorerKey: quality.scorerKey },
    score: quality.score({ input: "ask", output: "expected" }),
    at: Date.now()
  }])
})

// Await program inside a durable action; see the complete quickstart.
```

For a runnable composition including the database layers, see the
[Quickstart](./quickstart.md).

## ScoreGate

`ScoreGate` is the pure grading contract shared by runtime evaluations and the
`@smthrs/testing/ScoreGate` facade. Import it from `@smthrs/scorers/ScoreGate`
or the root `ScoreGate` namespace. It needs only Effect, with no store, runner,
or test framework. [Grade fixed samples](./guides/grade-fixed-samples.md)
documents every member, verdict rule, and error field. The fixed-suite test
runner remains in testing.

## A scorer is a declaration, not a flow body

`Scorer.make` returns a flow value carrying `Input` and `Result` as its declared
schemas, plus `score` and `scorerKey`. `score` is the only implementation:
`MakeOptions` omits `input`, `output`, `body`, `model`, and `flows`, so a scorer
cannot declare two implementations that disagree, and calling the flow itself
raises `FlowError{code: "missing_body"}` as any body-less flow does. `make`
rejects `body` and the dynamic-body options `model` and `flows` at construction,
including options whose value is `undefined`.

`scorerKey` is `sha256(canonical({id, version, config}))`, 64 lowercase hex
characters, and it is the durable identity written into every stored
observation. The `score` closure does not participate, so refactoring an
implementation leaves stored observations attributable. For what that identity
covers, see [Scorer identity](./concepts/scorer-identity.md).

`make` is a plan-time constructor and it throws. Every throw is a `ScorerError`
with code `invalid_declaration`:

- a non-string or blank `id` or `version`, named individually;
- a `body`, `model`, or `flows` option, even if `undefined`;
- a `config` carrying a member canonical JSON would drop (a function, a
  symbol, an `undefined` member, a symbol-keyed property, a cycle, or a
  non-finite number), or a non-enumerable own property, reported as a path and
  never as the value;
- a `config` nested more than 1,000 levels, reported at the bounded path;
- a `config` defining `toJSON`, including a `Date`, reported at its path;
- a `config` the canonical encoder refuses outright: a `Map`, a `Set`, a class
  instance, a typed array, or a `RegExp`.

Canonical JSON hashes the value returned by `toJSON`, so anything that
replacement loses is absent from the durable identity. Refusal is the only
decidable answer: inspecting the replacement would execute caller code a
second time with no promise that both calls agree.

The dropped-member rule exists because `scorerKey` is
`sha256(canonical({id, version, config}))` and canonical JSON mirrors
`JSON.stringify`. Without it, `{rubric: fn}` and `{}` would be one scorer
forever in the store.

`Scorer.Input` carries `input`, `output`, and the optional `groundTruth`,
`context`, and `latencyMs`. `Scorer.Result` carries a finite `score` in the
inclusive `[0, 1]` range plus an optional `reason` and `meta`.
`Scorer.validate` decodes a result against that contract and fails with
`invalid_score`, naming the offending score without retaining the whole result.

## Sampling

`Sampling` is `"all"`, `"none"`, or `{ratio, seed}` with `ratio` in the **open**
interval `(0, 1)` and a non-empty `seed`. Sample everything with `"all"` and
nothing with `"none"`; `0` and `1` are rejected, so each intent has one
spelling. The bound is in the schema, so an unusable policy cannot be
constructed and carried into a run.

`decide(sampling, targetStepKey, scorerKey)` is deterministic across processes
and replays. The material is length-prefixed and the FNV-1a hash runs over
UTF-8 bytes. Both rules are load-bearing, and golden vectors freeze them:
hashing UTF-16 code units collapsed every astral character in a
1024-code-point block onto one value, and joining components with `":"` gave
`("a:b", "c", "d")` and `("a", "b:c", "d")` one decision.
Changing either moves every sampling decision already taken downstream.

## Bindings

`Binding.make` attaches a scorer to a target flow with an optional
`groundTruth`, an optional `context`, and a sampling policy that defaults to
`"all"`. The target value is retained unchanged, so binding never alters its
step key. Nothing in this package calls `Sampling.decide` on a binding's
behalf; a host does, once per candidate step.

A binding is the error boundary: `Binding.scorer` is `Scorer<unknown>`, so a
scorer declared with its own typed failure binds without a cast and one list
holds scorers that fail in unrelated ways. Nothing is lost by erasing the type
here, because a binding never runs its scorer and the runner already accepts an
unknown scorer failure, recording it as an inconclusive observation.

## Failures

`ScorerError.code` is stable and its `cause` is preserved. No failure retains
the whole input; a schema issue names the offending path and a bound names the
offending field.

| Code                  | Raised by                                                                               |
| --------------------- | --------------------------------------------------------------------------------------- |
| `invalid_declaration` | `Scorer.make`, thrown at plan time.                                                     |
| `invalid_score`       | `Scorer.validate`, for a result outside the result contract.                            |
| `invalid_sampling`    | `Sampling.decide`, for a policy outside the vocabulary.                                 |
| `invalid_observation` | `ScoreStore.record` / `recordOnce`, for an observation it refuses to store.             |
| `invalid_request`     | A blank or oversized job identity, or a page bound out of range.                        |
| `inconclusive`        | Carried on an inconclusive observation whose scorer neither scored nor was interrupted. |
| `constraint`          | A database refusal that retrying cannot fix.                                            |
| `store`               | Any other persistence failure, including transient ones.                                |

Each code's symptom and fix is in [Troubleshooting](./troubleshooting.md).

## Scoring in durable actions

`Scoring.runBatchCorrelated(jobs, options?)` executes and records every job
in the calling fiber, returning an `Outcome` per job in input order. Outcomes
carry the identity, observation, and `recorded`: `persisted`, `duplicate`, or
`failed`. `Scoring.runBatch` returns only the observations.

The caller awaits scoring inside its own `@smthrs/flow` action. Its persisted
payload contains stable inputs and job identities; reconstruct score Effects
from those inputs when the action executes. Effects are not journal payloads.
The engine owns retries, deadlines, admission and crash recovery. There is no
background submission API, private queue, worker loop, or runner layer.

Scorer failures become inconclusive observations. Interruption propagates so
an interrupted action can resume. Store failures are logged with identity,
target and scorer annotations and reported as `recorded: "failed"`; use the
correlated API and fail the enclosing action when a failed write must retry.
A duplicate suppresses the insert; its returned observation describes this
attempt, not necessarily the previously persisted observation.

`concurrency` defaults to 1. Values other than positive safe integers use 1.
`ScoreStore.layerNoop` disables persistence while still executing scorers.

## Stores

`ScoreStore.Service` has five methods. `record` appends an observation.
`recordOnce(identity, observation)` claims the identity and appends in one
transaction. `observations(targetStepKey, scorerKey?, page?)` reads a bounded
page ordered by `(at, insertion)`. `aggregate(targetStepKey, scorerKey?)`
reports `{count, mean, min, inconclusive}` over that target, or `undefined`
when it has no observations of either kind.
`prune({ olderThan })` deletes observations and job claims whose observation
`at` is older than the cutoff and answers `{ observations, jobs }`.
Nothing else deletes from the store, so a host that scores live runs should
call it on a schedule. A pruned claim no longer suppresses a duplicate, so
prune only past the oldest job the host may still replay.

Four documented bounds govern the write and read paths, each exported as a
constant: an observation `reason` is at most `maxReasonBytes` (1,024) UTF-8
bytes, encoded `meta` at most `maxMetadataBytes` (65,536), a job identity at
most `maxIdentityBytes` (512), and an observation page at most
`maxObservations` (1,000) rows, which is also its default.

`SqlScoreStore.layer` implements the service over the SQL client and durable
writer from [`@smthrs/database`](/api/database), and applies this package's
five migrations when it is built. What it guarantees across a restart is in
[Durability](./durability.md).

## Snapshotting

Three handoffs decide what a later mutation can still change, and each one has
one answer.

Batch functions copy each job's scalar fields and observation keys when that
job starts. Keep inputs and score captures stable until execution finishes.

`record` and `recordOnce` copy and fully encode an observation when they are
_called_, not when the Effect they return is run. Building `record(observation)`, mutating the
object, and then running the Effect stores the observation as it stood at the
call.

`Binding` does **not** copy `context` or `groundTruth`. It is the one deliberate
exception: a ground truth is frequently a value with no JSON representation, and
refusing those at binding time would be the larger break. The reasoning is on
the `Binding` interface's own JSDoc. Pass values that do not change, or copy
before binding.

## Job identity

`recordOnce(identity, observation)` claims `identity` in
`flows_score_jobs` and writes the observation in the same transaction, so a
retried job records once. The identity must be non-empty, at most
`maxIdentityBytes` UTF-8 bytes, and stable across a restart. Build it with
`Scoring.jobIdentity([...parts])`, which length-prefixes each component: joining
parts with a delimiter lets two different tuples produce one identity, and one
shared identity drops every observation after the first.
The claim must report exactly zero or one affected row. Zero is a duplicate;
one proceeds to the observation insert; any other driver result fails and rolls
the transaction back.

## Migrations

`Migrations.run` applies all five score-store migrations against the provided
SQL client. It creates the shared ledger first and records each score migration
in `flows_scorers_migrations`. Both passes retry transient write conflicts, so
concurrent first runs can share one database. `Migrations.layer` applies them when the layer is
constructed. `SqlScoreStore.make` already runs them, so a composition that
builds the store needs neither.

## Reference

Every public export, once.

| Export                               | Category     | Summary                                                                           |
| ------------------------------------ | ------------ | --------------------------------------------------------------------------------- |
| `ScorerError.ScorerErrorCode`        | models       | The eight stable failure codes, as a schema and a type.                           |
| `ScorerError.ScorerError`            | errors       | A typed declaration, execution, or persistence failure.                           |
| `Scorer.Input`                       | schemas      | Input supplied to a scorer flow.                                                  |
| `Scorer.Result`                      | schemas      | Successful scorer output, carrying the inclusive `[0, 1]` score bound.            |
| `Scorer.Scorer`                      | models       | A declaration-only flow with an independent durable identity.                     |
| `Scorer.MakeOptions`                 | models       | Options for `Scorer.make`, minus `input`, `output`, `body`, `model`, and `flows`. |
| `Scorer.make`                        | constructors | Declares a scorer and derives its `scorerKey`. Throws at plan time.               |
| `Scorer.validate`                    | validation   | Decodes a scorer result against `Result`.                                         |
| `Binding.Binding`                    | models       | A `Scorer<unknown>`, ground truth, context, and sampling attached to a flow.      |
| `Binding.make`                       | constructors | Creates a binding, defaulting to sampling every target step.                      |
| `Sampling.Sampling`                  | schemas      | `"all"`, `"none"`, or a `{ratio, seed}` policy over the open interval `(0, 1)`.   |
| `Sampling.decide`                    | predicates   | Decides a sample from stable target, scorer, and seed material.                   |
| `ScoreStore.maxReasonBytes`          | models       | Maximum stored size of an observation `reason`, in UTF-8 bytes.                   |
| `ScoreStore.maxMetadataBytes`        | models       | Maximum encoded size of an observation `meta`, in UTF-8 bytes.                    |
| `ScoreStore.maxIdentityBytes`        | models       | Maximum size of a `recordOnce` job identity, in UTF-8 bytes.                      |
| `ScoreStore.maxObservations`         | models       | Largest page `observations` returns, and its default.                             |
| `ScoreStore.ObservationBase`         | models       | Fields shared by successful and inconclusive observations.                        |
| `ScoreStore.ScoreObservation`        | models       | A successful score retained by the store.                                         |
| `ScoreStore.InconclusiveObservation` | models       | A scorer failure retained without failing its target.                             |
| `ScoreStore.Observation`             | schemas      | The durable observation contract, as a runtime schema and a type.                 |
| `ScoreStore.Aggregate`               | models       | Count, mean, and minimum over successful scores, plus the inconclusive count.     |
| `ScoreStore.Page`                    | models       | Page bounds for `observations`: `limit`, `offset`, and the `before` filter.       |
| `ScoreStore.Service`                 | services     | The durable score store implementation.                                           |
| `ScoreStore.Pruned`                  | models       | Rows one `prune` call removed: `observations` and `jobs`.                         |
| `ScoreStore.ScoreStore`              | services     | Context service for durable scorer observations.                                  |
| `ScoreStore.makeNoop`                | constructors | Constructs an inoperative score store.                                            |
| `ScoreStore.layerNoop`               | layers       | Provides the inoperative score store.                                             |
| `ScoreStore.validate`                | validation   | Decodes an observation against `Observation` before it is persisted.              |
| `SqlScoreStore.make`                 | constructors | Builds the SQL-backed store and applies its migrations.                           |
| `SqlScoreStore.layer`                | layers       | Provides the SQL-backed score store.                                              |
| `Scoring.Job`                        | models       | One scorer execution request and its durable idempotency key.                     |
| `Scoring.BatchOptions`               | models       | Batch execution options.                                                          |
| `Scoring.Recorded`                   | models       | Whether a batch observation was persisted, duplicated, or failed.                 |
| `Scoring.Outcome`                    | models       | A batch observation tagged with its job identity and durable write result.        |
| `Scoring.runBatchCorrelated`         | execution    | Scores and records jobs in the calling fiber, with durable write outcomes.        |
| `Scoring.runBatch`                   | execution    | Returns the batch observations in input order.                                    |
| `Scoring.jobIdentity`                | constructors | Builds a length-prefixed `Job.identity` from its components.                      |
| `Scoring.inconclusive`               | converting   | Converts a scorer failure into a typed inconclusive observation.                  |
| `Migrations.run`                     | migrations   | Applies all score-store migrations.                                               |
| `Migrations.layer`                   | layers       | Applies score-store migrations when the layer is constructed.                     |

### ScoreGate export index

| Export                         | Kind      | Category     | Contract                                                                |
| ------------------------------ | --------- | ------------ | ----------------------------------------------------------------------- |
| `ScoreGate.ScoreGateCode`      | const     | codes        | The five stable grading and misuse codes.                               |
| `ScoreGate.InvalidScoreSample` | const     | codes        | Schema naming a rejected score observation.                             |
| `ScoreGate.ScoreGateError`     | class     | errors       | Typed grading misuse with optional threshold, actual, and samples.      |
| `ScoreGate.ScoreSample`        | type      | models       | One fixed score or inconclusive observation.                            |
| `ScoreGate.Verdict`            | type      | models       | Passed, Failed, or Inconclusive with findings and faults kept separate. |
| `ScoreGate.validateSamples`    | const     | gates        | Reject every non-finite or out-of-range score.                          |
| `ScoreGate.combine`            | const     | grading      | Compose findings and unresolved observations in first-seen order.       |
| `ScoreGate.grade`              | const     | grading      | Map a verdict to exit code 0, 1, or 5 and its full summary.             |
| `ScoreGate.ScoreExpectation`   | interface | constructors | Mean, minimum, and per-case threshold gates.                            |
| `ScoreGate.expectScores`       | const     | constructors | Build gates over caller-owned fixed samples.                            |

## Checks

`Checks` holds pure, synchronous text and action checks. Each returns a
`Check`, `{ id, pass, detail }`, where `detail` names what was found and never
exceeds 200 characters. `all` folds checks into the fraction passing, and
`scorer` declares a scorer whose score is that fraction and whose `meta` is
`{ pass, checks }`.

```typescript
import { Checks } from "@smthrs/scorers"

const style = Checks.scorer({
  id: "my-package/scorers/style",
  version: "1",
  config: { max: 120 },
  checks: ({ output }) => [
    Checks.length(String(output), { max: 120 }),
    Checks.opener(String(output), ["on it", "got it"]),
    Checks.truncated(String(output))
  ]
})
```

Links are read in three forms: Slack `<url|label>` and `<url>`, markdown
links (a bracketed label followed by the URL in parentheses), and bare
`http(s)://` URLs. Markdown targets can contain balanced parentheses, as in
`[Foo](https://en.wikipedia.org/wiki/Foo_(bar))`. Bare URLs may be wrapped in
backticks, bold, underscores or braces; trailing wrappers and punctuation are
stripped while balanced URL parentheses are kept. `words`, `questions`,
`barePaths` and `linkedReferences` read link labels as prose and skip link URLs.
`questions` counts questions closed with straight or curly quotes.
`truncated` recognizes inline backtick spans. A backtick fence closes on
a line with at least as many backticks as the opener and only whitespace
around them, with up to three leading spaces.

`includes` and `excludes` match string entries as literal whole words and
phrases case-insensitively, so "No" is not found in "not". Slashes, asterisks and
regex metacharacters in strings stay literal: `"/etc/hosts"` is a path and
`"renew*"` requires an actual asterisk. Intentional patterns use `RegExp`
values, such as `/renew\w*/i`. `includes` also accepts any-of groups containing
strings and patterns. Both checks try patterns against the text with
typographic quotes normalized to ASCII and against the original text.
For example, `/[“”]/u` matches curly quotes specifically.

`leakage` finds a literal string marker anywhere,
case-insensitively, even inside a longer token, so `token=SECRETabc123xyz`
leaks `SECRETabc123`. It trims surrounding whitespace, so a secret read from
a file with its trailing newline still matches. Its detail names the sink and
the marker's 1-based position, never the marker text. `opener` and `leakage`
ignore blank strings.

All three checks accept `RegExp` values with their own flags, adding global
matching internally without changing the caller's `lastIndex`. String quotes
and whitespace keep their existing normalization. For example,
`Checks.leakage([{ sink: "log", text: "secret-123" }], ["/secret-\\d+/"])` now
passes because the string is literal; pass `[/secret-\d+/]` to detect that pattern.
Likewise, replace former `"renew*"` stem entries with an explicit pattern.
Patterns and `linkedReferences` expressions run on the backtracking engine,
so they must come from the suite author, never from model output or a payload.
The built-in link, question and path scans run in linear time on any output.

`requiredLinks` ignores scheme and host case, a trailing slash and a fragment,
and accepts a found URL that extends the required one with a path or query.
`linkedReferences` accepts `/pull/` for a template containing `/issues/`.
`count` defaults to at least one call when no bound is set.

### Checks export index

| Export                    | Kind      | Category     | Summary                                                                        |
| ------------------------- | --------- | ------------ | ------------------------------------------------------------------------------ |
| `Checks.Check`            | interface | models       | `{ id, pass, detail }`; `detail` names what was found, at most 200 characters. |
| `Checks.Link`             | interface | models       | A found link: `url` and an optional `label`.                                   |
| `Checks.Reference`        | interface | models       | A reference `pattern` and the `url` template, with `$1`, it must link to.      |
| `Checks.Action`           | interface | models       | One recorded tool call: `tool` and `input`.                                    |
| `Checks.CountSpec`        | interface | models       | Tool, `where` field filter, bounds, and id for `count`.                        |
| `Checks.Emission`         | interface | models       | Text written to one named sink.                                                |
| `Checks.Summary`          | interface | models       | Fraction passing, whether all passed, and the failed checks.                   |
| `Checks.ScorerOptions`    | interface | models       | Scorer id, version, name, config, and the checks function.                     |
| `Checks.words`            | const     | measuring    | Counts words, reading link labels and skipping link URLs.                      |
| `Checks.length`           | const     | checks       | Word count within inclusive `min` and `max`.                                   |
| `Checks.includes`         | const     | checks       | Every literal word, phrase, or `RegExp` present; an array is any-of.           |
| `Checks.excludes`         | const     | checks       | No forbidden literal word, phrase, or `RegExp` match.                          |
| `Checks.opener`           | const     | checks       | The message does not open with a listed phrase.                                |
| `Checks.truncated`        | const     | checks       | No cut-off word, trailing ellipsis, or unclosed code fence.                    |
| `Checks.links`            | const     | extracting   | Slack, markdown, and bare links, deduplicated by URL.                          |
| `Checks.requiredLinks`    | const     | checks       | Every required URL or any-of group linked.                                     |
| `Checks.linkedReferences` | const     | checks       | Every reference in the prose linked to its template URL.                       |
| `Checks.pathExtensions`   | const     | models       | File extensions `barePaths` treats as naming a file.                           |
| `Checks.barePaths`        | const     | checks       | No file-system path outside link syntax.                                       |
| `Checks.questions`        | const     | measuring    | Counts sentences ending in `?`.                                                |
| `Checks.count`            | const     | checks       | Matching tool calls within inclusive bounds.                                   |
| `Checks.leakage`          | const     | checks       | No marker anywhere in any sink; names sink and marker position.                |
| `Checks.all`              | const     | combinators  | Folds checks into a score and a pass flag.                                     |
| `Checks.scorer`           | const     | constructors | Declares a scorer over a list of checks.                                       |

## Rubric

`Rubric` declares an LLM rubric judge as a scorer without a model dependency:
the caller supplies the `Judge`, a function from `{ system, prompt }` to the
reply text. Each criterion is scored 1 to 5 against its `low` and `high`
anchors. The score is `(mean - 1) / 4`, `meta` is the `Verdict`, and `pass`
follows the `Rule`, by default every score at least 3 and the mean at least
3.8.

```typescript
import { Rubric } from "@smthrs/scorers"
import { Effect } from "effect"

const judge: Rubric.Judge<never> = ({ system, prompt }) => Effect.succeed(callYourModel(system, prompt))

const tone = Rubric.make({
  id: "my-package/scorers/tone",
  version: "1",
  criteria: [{ id: "plain", question: "Is it plain language?", low: "Dense jargon", high: "Anyone could follow it" }],
  judge
})
```

`Scorer.Input.input` is the context string or `{ context, focus? }`, and
`output` the text judged. `render` fences each piece of content in a fence
longer than any backtick run inside it. `parse` reads the one JSON object with
`"scores"` in the reply, fenced or not, refuses a reply with two (a judge
quoting a verdict forged in the output) or with a `"scores"` key outside the
object it reads (the same quote beside a judge object that is invalid or cut
off), and requires an integer from 1 to 5 for every
criterion. An unparsable reply fails with code `invalid_score`; a rubric with
no criteria or duplicate ids throws `invalid_declaration`. Criteria, examples,
rule, and instructions are the scorer's `config`, so changing the rubric
changes the `scorerKey`. `agreement` measures a judge against human labels.

### Rubric export index

| Export                 | Kind      | Category     | Summary                                                                  |
| ---------------------- | --------- | ------------ | ------------------------------------------------------------------------ |
| `Rubric.Request`       | interface | models       | One judge request: `system` and `prompt`.                                |
| `Rubric.Judge`         | type      | models       | The caller-supplied model call: a request in, the raw reply out.         |
| `Rubric.Criterion`     | interface | models       | A criterion id, question, and the anchors for 1 and 5.                   |
| `Rubric.Example`       | interface | models       | A labelled calibration transcript and why it passes or fails.            |
| `Rubric.Judgement`     | interface | models       | Parsed scores per criterion and the judge's reason.                      |
| `Rubric.Verdict`       | interface | models       | A judgement and whether it passes the rule.                              |
| `Rubric.Rule`          | interface | models       | `minEach` and `minMean` pass thresholds.                                 |
| `Rubric.defaultRule`   | const     | models       | `{ minEach: 3, minMean: 3.8 }`.                                          |
| `Rubric.RenderOptions` | interface | models       | Criteria, examples, context, focus, output, and instructions.            |
| `Rubric.MakeOptions`   | interface | models       | Scorer identity, rubric, rule, instructions, and the judge.              |
| `Rubric.Agreement`     | interface | models       | Judge-versus-human agreement counts and accuracy.                        |
| `Rubric.render`        | const     | rendering    | Builds the judge request with fenced, inert content.                     |
| `Rubric.maxParseScan`  | const     | constants    | 16,777,216: the most characters `parse` scans before it refuses a reply. |
| `Rubric.parse`         | const     | parsing      | Reads the one scores object of a reply into a `Judgement`.               |
| `Rubric.decide`        | const     | predicates   | Applies a `Rule` to scores.                                              |
| `Rubric.make`          | const     | constructors | Declares a rubric scorer over a caller-supplied judge.                   |
| `Rubric.agreement`     | const     | calibration  | Counts judge agreement with human labels.                                |

## Scorers

Import `Scorers` from `@smthrs/scorers`, or the `@smthrs/scorers/Scorers` subpath.
`exact()` compares string `output` and string `groundTruth` after trimming edges
and collapsing whitespace; `contains()` checks case-sensitive containment.
Non-text input is inconclusive.

`latency({ maxMs, warnMs? })` reads milliseconds from numeric `context` or
`context.latencyMs`. The score is 1 through `warnMs` and falls linearly to 0
at `maxMs` when the thresholds differ. If they coincide, the score is 1
through `maxMs`. Latency above `maxMs` scores 0. The result includes
`meta.latencyMs` and `meta.maxMs`. Missing, negative or non-finite latency
is inconclusive. `maxMs` must be finite and positive. `warnMs` defaults to
`maxMs` and must be between 0 and `maxMs`, inclusive.

`schemaAdherence(schema, { id?, name?, version? })` decodes `output` with an
Effect schema whose decoder requires no services. Successful decoding scores 1.
A schema issue scores 0 with a concise reason. The scorer key includes the
encoded and decoded schema representations and any supplied identity options.
Set a distinct `id` or `version` for custom decoder behavior that shares the
same structural representation.

`rubric` is the existing `Rubric.make` contract.

`testsPass({ command, sandbox, timeoutMs? })` runs the declared command through
an already acquired `@smthrs/sandbox` session. It drains both output streams and
waits for the real exit: zero scores 1, every other valid exit scores 0. The
result includes `meta.exitCode`. Launch, transport or timeout failure raises
`ScorerError` with code `inconclusive`; `Scoring` retains it as an inconclusive
observation. The command scope closes on completion, interruption and timeout.
The default timeout is 60,000 ms; a blank command or a nonpositive/noninteger
timeout is an invalid declaration. Command and timeout enter the scorer identity.
The host selects the sandbox; the scorer does not grant filesystem or network access.

`diffSize({ max })` and `touchedFiles({ max })` grade string `output` containing
a complete text unified diff. `diffSize` counts added plus removed hunk lines;
`touchedFiles` counts distinct paths, including deleted files, with repeated
hunks deduplicated. Quoted paths can have a trailing tab or a tab followed
by a timestamp. Equality to the cap passes. Both return counts in `reason`
and `meta: { added, removed, files, count, max }`. Empty diffs count zero.
A git file entry with no hunks, such as an empty new file, a rename, a copy,
or a mode change, counts as one touched file and zero lines; its path comes
from `rename to` or `copy to`, or from a `diff --git` header whose two paths
match. Malformed, incomplete, or binary diffs, and git entries whose path
cannot be read, are inconclusive. `max` must be a nonnegative safe integer and
enters the scorer identity.

### Scorers export index

| Export                           | Kind      | Category | Summary                                                                      |
| -------------------------------- | --------- | -------- | ---------------------------------------------------------------------------- |
| `Scorers.exact`                  | const     | scorers  | Normalized text equality: trims edges and collapses whitespace.              |
| `Scorers.contains`               | const     | scorers  | Case-sensitive containment of ground-truth text.                             |
| `Scorers.LatencyOptions`         | interface | models   | Latency thresholds in milliseconds.                                          |
| `Scorers.latency`                | const     | scorers  | Grades latency measured in the scorer context.                               |
| `Scorers.SchemaAdherenceOptions` | interface | models   | Identity and name overrides for schema adherence.                            |
| `Scorers.schemaAdherence`        | const     | scorers  | Grades whether output decodes with an Effect schema.                         |
| `Scorers.rubric`                 | const     | scorers  | The existing model-agnostic 1 to 5 rubric scorer.                            |
| `Scorers.TestsPassOptions`       | interface | models   | A declared command and already acquired sandbox session.                     |
| `Scorers.testsPass`              | const     | scorers  | Grades sandbox command exit; launch and transport failure stay inconclusive. |
| `Scorers.DiffOptions`            | interface | models   | An inclusive nonnegative diff budget.                                        |
| `Scorers.diffSize`               | const     | scorers  | Added plus removed lines against an inclusive cap.                           |
| `Scorers.touchedFiles`           | const     | scorers  | Distinct file paths against an inclusive cap.                                |
