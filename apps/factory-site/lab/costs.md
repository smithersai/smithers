# Costs and benchmark review

`costs.mjs` exports `render`, `apply`, and `guard`. Browser forms, CLI and MCP use the same actions. There are no dependencies, network calls, executions or publications in this module. It reads real core timings, checks, warm hits and reused-output references from `ctx.book`; billing and detailed attempts require an actual measurement import.

1. Save the workload, exclusions, optimization-time budget, scoring rule, estimated charge, cold/warm percentages and proposed setting (`target`, or `null` for measurement only). Review the method and approve it **before execution**. Inspect state to obtain its SHA256, approval ID and base.
2. Execute that method using your runner. Export its measurements in the format below. Import and inspect the source receipts, cache fallback causes, preparation, turns and UI artifact references. A maintainer reviews passing evidence.
3. Compare two passing runs. Tasks, method and revision must match. Guidance comparisons additionally require fixed model, environment and ordered tools, with unseen tasks. Cost comparisons can vary these controls and report which ones changed. Only guidance and observed outcomes should vary for a guidance evaluation. Use **inspect the first change** to see the earliest milestone whose weighted charge or turn time changed. The full list still ranks differences by size. First-attempt outcomes and usability failures stay visible beside token and charge totals.
4. Request promotion review from a completed real issue. Simulated steps, missing mixed evidence, exceeded optimization budgets and unpriced charge scores block this request. Every exit from Factory and remaining dependency is included in the review result. Core verification and final human approval remain required.

The optional approval gate starts **off**. Enable it to block other approval paths without a matching measured proposal. Any method edit clears approval and proposal binding, even if the version label stays the same. Reapproval creates a new execution authorization; old imports cannot authorize it. A new accepted base requires fresh approval and execution. Changing only the comparison's hypothetical mix recomputes results without changing the approved method.

The first change compares milestone totals in recorded order. Every sample
with weight in the selected cold and warm mix must agree on that order.
Consecutive turns in one milestone count together. Revisiting a milestone
after another, conflicting orders or a missing earlier score can make the
first change unknowable. Mixed samples stay separate. A difference tells
you where to inspect the turns. It does not establish what caused the change.

## CLI

These commands configure methodology; they do not claim benchmark results. Choose the actual workload and budget before approval. `tevm-factory.mjs` accepts the same `lab costs` commands with its own available settings.

```sh
node smithers-factory.mjs lab costs '{"op":"method","data":{"version":"scheduler-cache-v1","workload":"Run the selected scheduler tests on the pinned revision and identical runner; repeat unchanged inputs with isolated cold, warm and mixed caches","exclusions":["Network integration tests"],"optimizationBudgetMs":60000,"scoring":"chargeUsd","estimateUsd":0.50,"mix":{"cold":40,"warm":60},"target":{"key":"jobs","value":8}}}'
node smithers-factory.mjs lab costs '{"op":"approve"}'
node smithers-factory.mjs lab costs '{"op":"inspect"}'
node smithers-factory.mjs lab costs '{"op":"policy","enabled":"on"}'
```

Import your real runner export, not a made-up example. The `data` value accepts a JSON object or a JSON string; browser text areas use strings.

```sh
node smithers-factory.mjs lab costs "$(node --input-type=module -e 'import {readFileSync} from "node:fs"; const data=JSON.parse(readFileSync("run-measurements.json","utf8")); process.stdout.write(JSON.stringify({op:"import",data}))')"
node smithers-factory.mjs lab costs '{"op":"review","id":"baseline"}'
node smithers-factory.mjs lab costs '{"op":"compare","kind":"guidance","left":"baseline","right":"short-guide","mix":{"cold":40,"warm":60}}'
node smithers-factory.mjs lab costs '{"op":"turns","milestone":"implement"}'
node smithers-factory.mjs lab costs '{"op":"propose","id":"short-guide","key":"jobs","value":8,"reason":"Review measured scheduler changes and remaining runner dependencies"}'
node smithers-factory.mjs lab costs '{"op":"export"}'
node smithers-factory.mjs lab costs '{"op":"remove","id":"baseline"}'
```

Use your imported run IDs and milestone names. Propose requires the exact target approved in the method, validates the current product's real contract and includes the recorded issue number. It returns a proposal for Factory, never an accepted change.

## Exact measurement format

All listed fields are required, including explicit `null` values. Unknown fields are rejected. Numeric measurements must be finite, nonnegative JSON numbers, counts must be integers, flags must be booleans. Do not omit unpaid or unpriced usage.

| Object | Required fields |
| --- | --- |
| Run | `id`, `methodHash`, `approvalId`, `base`, `startedAt`, `source`, `controls`, `optimizationMs`, `artifacts`, `passed`, `firstAttemptPassed`, `usabilityFailures`, `issue`, `samples` |
| Controls | `model` (include configuration), `environment` (runner/runtime identity), `tools` (ordered string array), `tasks` (ordered nonempty string array), `guidance` (version/digest), `unseen` |
| Issue | `null`, or `{number, completed, command, steps, dependencies}`; `steps` is a nonempty array of `{name, simulated, leftFactory}`, dependencies are strings |
| Sample | `{mode, elapsedMs, preparation, distribution, turns, cache}`; mode is `cold`, `warm` or `mixed`; distribution is `{cold, warm}` totaling 100 |
| Turn | `{milestone, label, contextTokens, inputTokens, outputTokens, retries, tools, elapsedMs, chargeUsd}` |
| Cache | `{expectedHits, observedHits, selected, criticalPath, optimization, fallback}` |

`methodHash`, `approvalId` and `base` must exactly match the inspected approval. `startedAt` is UTC ISO with milliseconds, after approval and no later than import time. `source` identifies original receipts; `artifacts` contains references to actual captured UI/results, not embedded HTML. References are shown as text; inspect files with your existing tools. `optimizationMs` records time spent optimizing against the approved budget.

Sample `elapsedMs` is measured wall time; turn `elapsedMs` is each turn's duration. Cumulative turn time can exceed wall time when work overlaps. Charge is measured USD for that turn only, or `null` when unknown; never substitute a token-price guess. `contextTokens` is repeated context already included in `inputTokens`. Source exports must avoid double-counting retries, cached context or cumulative invoices.

Cache `selected` and `criticalPath` are arrays of measured task names. `fallback` is a cause string or `null`; a disabled optimization or missed expected hits requires a cause. Cold samples require 100% cold; warm samples require 100% warm. Describe actual state preparation in `preparation`. Mixed-workload promotion additionally requires a measured mixed sample with exactly the approved distribution.

Comparison mixtures are explicitly **modeled**, using per-mode sample means weighted by the chosen distribution. Measured mixed samples remain separate. Missing modes or any unpriced participating turn produce an unknown score; known subtotals and unpriced turns/tokens remain available. Milestone time differences sum turn durations, while overall time comparisons use measured wall time. `firstAttemptPassed` is a run-level outcome, not a per-task success rate; usability failures are recorded counts, not an automated UI evaluation.

Up to 24 immutable imports, 12 samples per run and 96 turns per sample are allowed, subject to the 256 KiB state and structural bounds. Remove runs to make room; export first if needed. Imports retain the exact method and approval snapshots for later inspection. Method text is limited to 1,200 characters, exclusions to 24 entries, IDs to 96 safe identifier characters and optimization time to 24 hours. The test fixtures are synthetic validation inputs, not performance evidence.

## Integration and limits

Factory saves evidence, verifies proposals and checks the latest policy before approval. Gate bindings match base, method, setting/value and issue; another base, edited method or removed evidence requires a new request. Gate failures explain remediation. No direct core approval is performed here.

MCP may save methods (invalidating approval), import, compare, inspect turns, inspect state and export. Only `ctx.human === true` may approve methods, set policy, review evidence, remove imports or request promotion. Imports are unreviewed even when submitted by a maintainer. Measurements, experimental command completion, unseen status and artifact provenance are source-reported and require human inspection; this module does not authenticate provider invoices, execute benchmarks or inspect image files.

Run validation: `node --test costs.test.mjs`.
