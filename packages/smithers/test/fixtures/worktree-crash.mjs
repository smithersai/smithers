// Runs one worktree operation and dies with SIGKILL before the Nth child
// process, so that no finalizer runs. Prints how many calls a full run makes.
import { open } from "../../src/internal/Worktrees.ts"
import { nodeHost } from "../../src/internal/WorktreeFiles.ts"

const [, , cwd, operation, name, die] = process.argv
const real = nodeHost(process.env, cwd)
let calls = 0
const host = {
  ...real,
  run: (...call) => {
    if (calls++ === Number(die)) process.kill(process.pid, "SIGKILL")
    return real.run(...call)
  }
}
const worktrees = await open(host, cwd)
if (operation === "create") await worktrees.create(name)
else await worktrees.clean(name)
console.log(calls)
