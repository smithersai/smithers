import { Effect } from "effect"
import { CaseExecutor, Runner } from "../../../packages/smithers/agent/evals/src/index.ts"
import * as agent from "../../../packages/smithers/agent/regression/agent.eval.ts"

// Exercise the production loop with the repository's offline provider and scorer.
// Only case identifiers, scorer identities and pass/fail leave this process.
export const measureAgent = (at: string) => Effect.runPromise(agent.suite.pipe(
  Effect.flatMap(suite => Runner.run(suite, { runId: "product-health", sampleId: "offline", at, scorer: agent.scoring })),
  Effect.provideService(CaseExecutor.CaseExecutor, agent.executor),
  Effect.map(run => run.observations.map(o => ({
    case: o.case, kind: o.kind, scorer: o.scorer, ...(o.kind === "score" ? { score: o.score } : {})
  })))
))
