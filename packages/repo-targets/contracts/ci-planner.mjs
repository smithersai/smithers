/** Serial CLI host with a deadline enforced outside the planner's event loop. */
import { fork } from "node:child_process"
import { once } from "node:events"
import { realpath } from "node:fs/promises"
import { isMain } from "../scripts/workspace-root.mjs"

/**
 * What planning may read: where the host keeps its files, how its output is
 * shown, and which toolchain it finds. A variable that is in neither list does
 * not reach a declaration, so a secret a CI step gains later stays out.
 */
const plannerKeys = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "PWD", "TMPDIR", "TEMP", "TMP", "LANG", "TZ",
  "TERM", "NO_COLOR", "FORCE_COLOR", "CI", "GITHUB_ACTIONS", "NODE_V8_COVERAGE",
  "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
  "PNPM_HOME", "CARGO_HOME", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "GOROOT", "GOPATH", "GOMODCACHE", "GOFLAGS",
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES"
])
/** The runner's directories, the locale, and this repository's own settings. */
const plannerPrefixes = /^(?:RUNNER|LC|SMITHERS|SMTHRS)_/i
/** A name that holds a secret, even among this repository's settings. The cache URL is one half of cache access. */
const credential = /TOKEN|SECRET|PASSW|CREDENTIAL|CAPABILITY|_KEY$|_AUTH$|^SMITHERS_CACHE_URL$/i
const isCredential = (key) => credential.test(key)

export const plannerHasCredentials = () => Object.keys(process.env).some(isCredential)

/** Only pass credential-free environments to planning and declaration loading. */
export const plannerEnvironment = (environment = process.env) =>
  Object.fromEntries(
    Object.entries(environment).filter(([key]) =>
      !isCredential(key) && (plannerKeys.has(key.toUpperCase()) || plannerPrefixes.test(key))
    )
  )

/** Keep cancellation cooperative, then preempt even synchronous or signal-ignoring work. */
export const requestPlan = (child, request, {
  timeoutMs = 120_000,
  graceMs = 1_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) =>
  new Promise((resolve, reject) => {
    let timedOut = false
    let hardKill
    const deadline = setTimer(() => {
      timedOut = true
      child.kill("SIGTERM")
      hardKill = setTimer(() => child.kill("SIGKILL"), graceMs)
    }, timeoutMs)
    const finish = (error, value) => {
      clearTimer(deadline)
      clearTimer(hardKill)
      child.removeListener("message", message)
      child.removeListener("error", failed)
      child.removeListener("exit", exited)
      if (timedOut) reject(new Error(`Planning ${request.verb} ${request.pattern} timed out after ${timeoutMs}ms`))
      else if (error) reject(error)
      else resolve(value)
    }
    const message = (reply) => {
      if (reply?.type !== "plan") return
      finish(reply.error === undefined ? undefined : new Error(reply.error), reply.value)
    }
    const failed = (error) => finish(error)
    const exited = (code, signal) => finish(new Error(`Planner exited with ${code ?? signal}`))
    child.on("message", message)
    child.once("error", failed)
    child.once("exit", exited)
    child.send(request, (error) => {
      if (error) finish(error)
    })
  })

/** One child keeps loaded CLI modules across selections; failed children are never reused. */
export const createPlanner = ({ inventoryRoot } = {}) => {
  let child
  const close = async () => {
    const previous = child
    child = undefined
    if (previous === undefined || previous.exitCode !== null || previous.signalCode !== null) return
    const exited = once(previous, "exit")
    previous.kill("SIGKILL")
    await exited
  }
  const request = async (verb, pattern, workspace, timeoutMs, metadata = false, selection) => {
    // The child inherits none of the parent's flags (including --test).
    // The VibeLang loader is explicit because it imports workspace sources.
    child ??= fork(new URL(import.meta.url), inventoryRoot ? ["--worker", inventoryRoot] : ["--worker"], {
      execArgv: [`--import=${import.meta.resolve("vibelang/register")}`],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      env: plannerEnvironment()
    })
    try {
      return await requestPlan(child, { verb, pattern, workspace, metadata, selection }, { timeoutMs })
    } catch (error) {
      await close()
      throw error
    }
  }
  return {
    plan: request,
    inventoryPlan: (verb, pattern, workspace, selection) => request(verb, pattern, workspace, undefined, true, selection),
    verifyInventory: () => request("verify-inventory", [], inventoryRoot),
    inventory: (workspace) => request("inventory", workspace, workspace, 10 * 60_000),
    close
  }
}

if (isMain(import.meta) && process.argv[2] === "--worker") {
  // Finish evaluating this helper before awaiting its importing module.
  // Awaiting the cycle at module scope leaves the child with unsettled TLA.
  const allowed = plannerEnvironment()
  for (const key of Object.keys(process.env)) if (!(key in allowed)) delete process.env[key]
  const entry = import("./ci-inventory.mjs")
  const inventoryRoot = process.argv[3]
  let snapshot
  let verifyInstallations
  process.on("message", async ({ verb, pattern, workspace, metadata, selection }) => {
    try {
      const { inventoryPlan, plannedInProcess, resolveInventory } = await entry
      // A snapshot belongs to this credential-free child and to this one batch.
      // Ordinary planning requests, including other workspaces, never borrow it.
      const batch = inventoryRoot !== undefined && inventoryRoot === workspace
      if (batch && (metadata || verb === "verify-inventory")) {
        const { beginInventory, openPackageIndex } = await import("@smthrs/build-cli/Cli")
        if (verb === "verify-inventory") {
          const current = await openPackageIndex({ workspace })
          // PackageLoader interns graphs by the digest of their import closure.
          const rows = current.targets()
          if (!snapshot || snapshot.workspace !== current.workspace || snapshot.targets().length !== rows.length ||
            snapshot.targets().some((row, i) => row.label !== rows[i].label || row.target !== rows[i].target)) {
            throw new Error("Workspace declarations changed during CI inventory. Run the inventory again.")
          }
          await verifyInstallations()
          snapshot = undefined
          verifyInstallations = undefined
          process.send({ type: "plan", value: true })
          return
        }
        if (!snapshot) {
          snapshot = await openPackageIndex({ workspace })
          verifyInstallations = beginInventory(snapshot)
        }
      }
      // The CLI compares --workspace to the canonical index root exactly.
      // Use that spelling only when the caller's path resolves to the same
      // root. A package subdirectory must retain its own selection context.
      const directory = batch && metadata && workspace !== snapshot.root && await realpath(workspace) === snapshot.root
        ? snapshot.root
        : workspace
      const value = verb === "inventory" ? await resolveInventory() :
        metadata ? await inventoryPlan(verb, pattern, directory, batch ? snapshot : undefined, selection) :
        await plannedInProcess(verb, pattern, workspace)
      process.send({ type: "plan", value })
    } catch (error) {
      process.send({ type: "plan", error: String(error) })
    }
  })
  process.once("disconnect", () => process.exit(0))
}
