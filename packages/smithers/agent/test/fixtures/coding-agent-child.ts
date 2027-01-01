/**
 * One host process for the CodingAgent case that needs a real process boundary.
 *
 * `node coding-agent-child.ts <root>` starts the shared run over the database in
 * `root`, prints `{"requests":[...]}` once its second model request is open, and
 * holds that request until the process is killed.
 */
import { Effect } from "effect"
import { firstTurnOnly, midRun, reviewer, sqliteHost } from "./coding-agent-stack.ts"

const requests: Array<string> = []
const reached = Effect.sync(() => process.stdout.write(JSON.stringify({ requests }) + "\n"))

Effect.runPromise(
  reviewer.run(midRun.task, { executionId: midRun.executionId }).pipe(
    Effect.provide(sqliteHost(reviewer, process.argv[2]!, "before", firstTurnOnly(requests, reached)))
  )
).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${String(error)}\n`)
    process.exit(1)
  }
)
