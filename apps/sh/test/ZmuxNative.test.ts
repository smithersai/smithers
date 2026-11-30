import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { resolve } from "node:path"
import { expect, it } from "vitest"

const release = process.env["ZMUX_RELEASE_DIR"]
const sdk = process.env["ZMUX_SDK_DIR"]

/** Requires independently checksummed native v0.5.0 and SDK source fixtures.
 * Uses actual Unix sockets and guest stdio executables; never fetches,
 * starts a network listener, or changes a real user's terminal session. */
it.skipIf(!release || !sdk)("official SDK stdio preserves the native PTY and enforces viewer modes", async () => {
  const result = await promisify(execFile)(
    "python3",
    [resolve(import.meta.dirname, "../scripts/test-terminal-native.py"), release!, sdk!],
    { timeout: 30000, maxBuffer: 64 * 1024 },
  )
  expect(result.stderr).toBe("")
  expect(result.stdout).toContain("exited-pane no-respawn verified")
}, 35000)
