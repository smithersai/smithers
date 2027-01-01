// A native executable works with CreateProcess as well as POSIX. Run the
// actual jj for each operation except the exact fault the test requests.
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

const args = process.argv.slice(2)
const executable = process.execPath
const mode = basename(executable, ".exe")
const control = (name: string) => join(dirname(executable), name)
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const fail = (what: string): never => {
  process.stderr.write(what + " failed on purpose\n")
  process.exit(1)
}

if (mode === "registration") {
  appendFileSync(control("calls"), args.join(" ") + "\n")
  const command = args[0] + " " + args[1]
  if (command === "op restore" || command === "workspace add") {
    const hold = control("hold-" + args[1])
    writeFileSync(control("started-" + args[1]), "")
    while (existsSync(hold)) pause(10)
  }
} else if (args[0] === "restore") {
  if (mode === "stalled-pin") {
    writeFileSync(executable + ".started", "")
    pause(8_000)
    process.exit(0)
  }
  if (mode === "pin-failure" && existsSync(executable + ".fail")) {
    unlinkSync(executable + ".fail")
    fail("pin")
  }
  if (mode === "forget-failure" || mode === "stalled-forget") fail("pin")
} else if (args[0] === "workspace" && args[1] === "forget") {
  if (mode === "forget-failure") fail("forget")
  if (mode === "stalled-forget") {
    writeFileSync(executable + ".forgetting", "")
    pause(12_000)
    process.exit(0)
  }
}

const result = spawnSync("jj", args, { stdio: "inherit" })
if (result.error) throw result.error
process.exit(result.status ?? 1)
