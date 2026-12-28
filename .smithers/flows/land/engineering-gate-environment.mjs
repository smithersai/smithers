import { existsSync } from "node:fs"
import { join } from "node:path"
import { runProcess } from "./process.mjs"

// Names of credentials, of sockets that sign with one, and of databases. Tools read several of these in lowercase.
const credential = /token|secret|passw(?:or)?d|passphrase|credential|(?:private|api|access|signing|encryption)_?key|(?:^|_)(?:auth|pat|dsn)$|authorization|cookie|auth_sock|pgpass|pgservice|(?:database|postgres(?:ql)?|pg|neon|mysql|redis|mongo(?:db)?)(?:_[a-z]+)*_ur[li]$/i
// A URL that carries its own password, whatever its variable is called.
const passwordUrl = /^[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]+@/i
// These change what a gate runs, or reach GitHub through the machine's own identity.
const loader = /^(?:SMITHERS_GITHUB_PROXY|BASH_ENV|ENV|NODE_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES)$|^BASH_FUNC_|^GIT_CONFIG_/

/** Repository generators and gates run a change's own code, so they inherit no database or publication credential. */
export function engineeringGateEnvironment(environment) {
  const gateEnvironment = { ...environment }
  for (const [key, value] of Object.entries(gateEnvironment)) {
    if (credential.test(key) || loader.test(key) || passwordUrl.test(value ?? "")) delete gateEnvironment[key]
  }
  return gateEnvironment
}

/** What one `--test` command may take; a land counts it into the lease it holds meanwhile. */
export const testBudgetMs = 40 * 60 * 1000
/** Runs one `--test` command without the publisher's credentials, and answers why it failed, or undefined. */
export async function runLandingTest(root, command, { signal } = {}) {
  const result = await runProcess("bash", ["-o", "pipefail", "-c", command], { cwd: root, stream: true, signal, timeoutMs: testBudgetMs, env: engineeringGateEnvironment(process.env) })
  return result.status === 0 ? undefined : `${command} (${result.status ?? result.signal})`
}

export function requireEngineeringGateHome(environment) {
  if (!environment.HOME || existsSync(join(environment.HOME, ".config/issue-claim"))) {
    throw new Error("Engineering gates require an isolated home without ~/.config/issue-claim.")
  }
}
