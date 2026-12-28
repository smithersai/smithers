// A real project whose release check fails, and the real `smthrs` commands that run it.
// The flow calls no model, needs no account and reads two files.
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

const packageRoot = resolve(import.meta.dirname, "../../../packages/smithers")
const binary = process.env.SMTHRS_BIN
if (binary && !isAbsolute(binary)) throw new Error("SMTHRS_BIN must be an absolute path")

/** The `smthrs` under test: `SMTHRS_BIN`, or this checkout's source. */
export const smthrs = binary
  ? { command: binary, args: [] }
  : { command: process.execPath, args: ["--no-warnings", join(packageRoot, "src/bin.ts")] }

const flow = `import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, FileSystem, Schema } from "effect"

class CheckFailed extends Schema.TaggedError<CheckFailed>()("release/CheckFailed", { message: Schema.String }) {}

const Changelog = Action.make("release/Changelog", { payload: {}, success: Schema.String, error: CheckFailed })

export const layer = Changelog.toLayer(() =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const version = (yield* fs.readFileString("VERSION").pipe(Effect.orDie)).trim()
    const changelog = yield* fs.readFileString("CHANGELOG.md").pipe(Effect.orDie)
    if (!changelog.includes("## " + version)) {
      return yield* new CheckFailed({ message: "CHANGELOG.md has no entry for " + version })
    }
    return version
  })
)

export default Flow.make("release-check", {
  description: "Check that the changelog names the current version",
  capabilities: ["fs:read:**"],
  effects: { reads: ["VERSION", "CHANGELOG.md"], writes: [], mode: "expected", onConflict: "serialize", tier: "sealed" },
  payload: {},
  success: Schema.String,
  error: CheckFailed,
  body: Node.capture({}, () => Changelog.call({}))
})
`

/** An environment that carries no login, provider key, remote or git setting from the caller. */
export const environment = (project) => ({
  PATH: process.env.PATH,
  TMPDIR: process.env.TMPDIR,
  HOME: project.home,
  XDG_CONFIG_HOME: project.home,
  XDG_DATA_HOME: project.home,
  GIT_CONFIG_NOSYSTEM: "1",
  SMITHERS_BACKEND: "sqlite",
  SMITHERS_DISABLE_SYSTEM_KEYRING: "1",
  NODE_NO_WARNINGS: "1"
})

const git = (project, ...args) =>
  execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", ...args], {
    cwd: project.root,
    env: environment(project),
    encoding: "utf8"
  }).trim()

/** Commits every project file and returns the new revision. */
const commit = (project, message) => {
  git(project, "add", "--all")
  git(project, "commit", "--quiet", "--message", message)
  return git(project, "rev-parse", "HEAD")
}

/** Creates and commits the project under `directory`, with its own home beside it. */
export const createProject = (directory) => {
  const project = { root: join(realpathSync(directory), "project"), home: join(realpathSync(directory), "home") }
  mkdirSync(join(project.root, ".smithers/flows/release-check"), { recursive: true })
  mkdirSync(project.home)
  writeFileSync(join(project.root, ".smithers/flows/release-check/flow.ts"), flow)
  writeFileSync(join(project.root, "VERSION"), "1.4.0\n")
  writeFileSync(join(project.root, "CHANGELOG.md"), "# Changes\n\n## 1.3.0\n")
  // Smithers records a git revision only for a clean tree, so its own state stays ignored.
  writeFileSync(join(project.root, ".gitignore"), ".flows/\nnode_modules\n")
  symlinkSync(join(packageRoot, "node_modules"), join(project.root, "node_modules"), "dir")
  git(project, "init", "--quiet")
  return { ...project, revision: commit(project, "Release check") }
}

/** Does what the failed check asks a person to do. Returns the new revision. */
export const fixChangelog = (project) => {
  writeFileSync(join(project.root, "CHANGELOG.md"), "# Changes\n\n## 1.4.0\n\n## 1.3.0\n")
  return commit(project, "Describe 1.4.0")
}

/** Runs one `smthrs` command in the project and returns its exit status and raw output. */
export const run = (project, ...args) => {
  const result = spawnSync(smthrs.command, [...smthrs.args, ...args, "--json"], {
    cwd: project.root,
    env: environment(project),
    encoding: "utf8",
    timeout: 240_000
  })
  if (result.error) throw result.error
  return { status: result.status, stderr: result.stderr, stdout: result.stdout }
}
