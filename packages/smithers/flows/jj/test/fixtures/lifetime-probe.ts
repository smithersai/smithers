// Stand in for one long-running command. The process whose PID is recorded
// holds the pipes itself, so cancellation must reap that exact invocation.
import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

if (process.argv[2] === "--version") {
  process.stdout.write("jj 0.39.0\n")
} else {
  writeFileSync(join(dirname(process.execPath), "started"), String(process.pid))
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}
