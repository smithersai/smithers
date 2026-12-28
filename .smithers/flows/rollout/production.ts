import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Apply, type Job, stacks } from "./delivery.ts"
import { mvpReceipt } from "./flow.ts"
import { rollout, type RolloutReceipt } from "./runtime.ts"
import { git, github, publish } from "./source.ts"
import { qualifiedWorkerHost, type WorkerArtifact, type WorkerRolloutPorts } from "./worker.ts"

/** The private deployment layer owns provider state, authenticated gates and leases.
 * "safe" requires a known baseline and permission to apply the plan. A failed
 * read or an unsettled previous publication must never be treated as "safe".
 */
export interface Lease {
  probe(): Promise<"verified" | "safe" | "unknown">
  environment(): Promise<NodeJS.ProcessEnv>
  worker(): Promise<{ artifact: WorkerArtifact; ports: WorkerRolloutPorts }>
}
export interface Production {
  withLease(job: Job, work: (lease: Lease) => Promise<"verified">): Promise<"verified">
  fablePassed(sha: string): Promise<boolean>
}

type Command = (cwd: string, args: Array<string>, env?: NodeJS.ProcessEnv) => Promise<string>
export const command: Command = (cwd, [program, ...args], env) =>
  new Promise((resolve, reject) => {
    // Never pass controller credentials to package installation/build scripts.
    const child = spawn(program!, args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: "true", ...env },
      stdio: ["ignore", "pipe", "ignore"]
    })
    const chunks: Array<Buffer> = []
    if (args[0] === "build.mjs" && cwd.endsWith(stacks.observer)) {
      child.stdout.on("data", (chunk) => chunks.push(chunk))
    } else {
      child.stdout.resume()
    }
    child.once("error", reject)
    child.once("close", (code) => {
      if (code !== 0) reject(new Error("Delivery command failed"))
      else resolve(Buffer.concat(chunks).toString())
    })
  })

/** Production ran this revision, its checks failed and the rollout went back: applying it again would do the same. */
export class Rejected extends Error {}
const wentBack = (receipt: RolloutReceipt) =>
  (receipt.status === "rolled-back" || receipt.status === "rollback-failed") &&
  receipt.checks.some((check) => check.status === "failed")

/** The receipt of a rollout that began at or after `since`; an older one belongs to another revision. */
const receiptSince = (path: string, since: number): RolloutReceipt | undefined => {
  try {
    const receipt = JSON.parse(readFileSync(path, "utf8")) as RolloutReceipt
    return Date.parse(receipt.startedAt) >= since ? receipt : undefined
  } catch {
    return undefined
  }
}

export async function deploy(
  root: string,
  job: Job,
  lease: Lease,
  exec: Command = command,
  receipts: string = mvpReceipt()
) {
  const target = job.target
  if (target === "npm") throw new Error("Use the trusted publisher")
  if (target === "bugs") {
    const { artifact, ports } = await lease.worker()
    if (artifact.revision !== job.sha) throw new Error("Wrong artifact revision")
    const receipt = await rollout(qualifiedWorkerHost("bug-worker", artifact, ports))
    if (receipt.status === "passed") return
    if (wentBack(receipt)) throw new Rejected("Worker checks failed")
    throw new Error("Worker rollout failed")
  }
  const cwd = join(root, stacks[target])
  const env = await lease.environment()
  if (target === "mvp") {
    await exec(cwd, ["pnpm", "run", "deploy:preflight"], env)
    await exec(cwd, ["pnpm", "run", "plan"], env)
    const started = Date.now()
    try {
      await exec(root, ["pnpm", "exec", "smthrs", "flow", "start", "rollout", "--wait"], env)
    } catch (error) {
      const receipt = receiptSince(receipts, started)
      throw receipt && wentBack(receipt) ? new Rejected("App checks failed") : error
    }
    return
  }
  if (target === "sh") {
    await exec(cwd, ["pnpm", "run", "deploy"], env)
    return
  }
  if (target === "cache" || target === "vibelang") {
    await exec(cwd, ["pnpm", "run", "plan"], env)
    await exec(cwd, ["pnpm", "run", "deploy", "--yes"], env)
    return
  }
  if (!env.ALCHEMY_STAGE || (target === "redirects" && !env.DOCS_REDIRECT_ZONE)) {
    throw new Error("Missing production configuration")
  }
  if (target === "ci") await exec(root, ["node", "packages/ci/scripts/site/build.mjs"])
  if (target === "factory") await exec(cwd, ["node", "build.mjs"])
  if (target === "observer") {
    const bundle = await exec(cwd, ["node", "build.mjs"])
    if (!bundle.trim()) throw new Error("Empty observer bundle")
    mkdirSync(join(cwd, "dist"), { recursive: true })
    writeFileSync(join(cwd, "dist/worker.mjs"), bundle)
  }
  if (target === "redirects") {
    await exec(cwd, ["bun", "test", "src/docsRedirect.test.ts", "src/docsRedirect.workerd.test.ts"])
  }
  const args = [join(root, "apps/bug-worker/node_modules/.bin/alchemy"), "deploy", "--stage", env.ALCHEMY_STAGE]
  await exec(cwd, [...args, "--dry-run"], env)
  await exec(cwd, [...args, "--yes"], env)
  if (target === "redirects") await exec(cwd, ["node", "scripts/probe.mjs"], env)
}

export async function reconcile(job: Job, host: Production, apply: (lease: Lease) => Promise<void>) {
  return host.withLease(job, async (lease) => {
    const before = await lease.probe()
    if (before === "verified") return "verified"
    if (before !== "safe") throw new Error("Uncertain live revision")
    await apply(lease)
    if (await lease.probe() !== "verified") throw new Error("Live revision or smoke check failed")
    return "verified"
  })
}

// Use a fresh checkout of the fetched object, never the controller's working tree.
export async function checkout(
  root: string,
  state: string,
  job: { sha: string; target: string },
  work: (cwd: string) => Promise<void>
) {
  const cwd = mkdtempSync(join(state, "checkout-"))
  try {
    git(root, "clone", "--shared", "--no-checkout", "--", root, cwd)
    git(cwd, "remote", "set-url", "origin", git(root, "remote", "get-url", "origin"))
    if (job.target === "proposal" || job.target === "npm") {
      // Local checkout identity is not inherited by a clone. Avoid defaulting to
      // the build machine's hostname on a public commit or annotated tag.
      const author = /^(.+) <([^<>]+)> /.exec(git(root, "var", "GIT_AUTHOR_IDENT"))
      if (!author || !author[1] || !author[2] || author[2].endsWith(".local")) throw new Error("Set a Git identity")
      git(cwd, "config", "user.name", author[1])
      git(cwd, "config", "user.email", author[2])
    }
    git(cwd, "checkout", "--detach", job.sha)
    if (git(cwd, "rev-parse", "HEAD") !== job.sha) throw new Error("Checkout mismatch")
    if (job.target === "mvp") {
      await command(cwd, ["pnpm", "--dir", "apps/mvp", "run", "deploy:install"])
      await command(cwd, ["pnpm", "install", "--frozen-lockfile", "--filter", "@smithers/release-workflows..."])
    } else if (job.target !== "proposal") {
      await command(cwd, ["pnpm", "install", "--frozen-lockfile"])
    }
    await work(cwd)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export const production = (root: string, state: string, host: Production): Apply => async (job) => {
  if (job.target !== "npm") {
    // Remembered here, because the private host may wrap what its lease's work throws.
    let rejected = false
    const apply = async (lease: Lease) => {
      try {
        await (job.target === "bugs"
          ? deploy(root, job, lease)
          : checkout(root, state, job, (cwd) => deploy(cwd, job, lease)))
      } catch (error) {
        rejected = error instanceof Rejected
        throw error
      }
    }
    return reconcile(job, host, apply).catch((error) => {
      if (rejected) return "rejected" as const
      throw error
    })
  }
  // A release without its review yet is waiting, not failing: ask again on the next pass.
  let reviewed = true
  return publish(
    job,
    github(root, job.sha, async (tag) => {
      reviewed = await host.fablePassed(job.sha) === true
      if (!reviewed) throw new Error("Missing release review")
      await checkout(root, state, job, async (cwd) => {
        git(cwd, "fetch", "--tags", "origin", "refs/heads/main:refs/remotes/origin/main")
        git(cwd, "merge-base", "--is-ancestor", job.sha, "refs/remotes/origin/main")
        const release = ".smithers/flows/release/"
        await command(cwd, ["node", release + "set-release-version.mjs", "--check", job.version])
        await command(cwd, ["node", release + "generate-changelog.mjs", "--check", "--version", job.version])
        git(cwd, "tag", "-a", tag, "-m", "Release " + tag, job.sha)
        git(cwd, "push", "--no-follow-tags", "origin", "refs/tags/" + tag)
      })
    })
  ).catch((error) => {
    if (!reviewed) return "pending" as const
    throw error
  })
}
