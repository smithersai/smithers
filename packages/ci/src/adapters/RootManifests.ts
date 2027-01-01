/**
 * The test command a repository's root build manifest implies, for a tree
 * whose CI declares none: `go test ./...` for `go.mod`, `cargo test` for
 * `Cargo.toml`, `zig build test` for `build.zig` and `pytest` for a
 * `pyproject.toml` that names pytest or sits beside a `tests/` directory.
 *
 * They stand in only where no GitHub workflow runs on a push or a pull
 * request and no root `package.json` declares a test: a workflow that may
 * run, even blocked, is the repository's own word on what its checks are,
 * and a manifest never substitutes for it. Given the host's tools, a command
 * whose tool the host lacks is kept, blocked as `missing_tool:<command>`.
 *
 * @since 1.0.0
 */

import { canonicalDigest } from "../chain/index.ts"
import type { HostTools } from "./Toolchains.ts"
import type { Check } from "./Workflows.ts"

interface Implied {
  readonly manifest: string
  /** The host tool the command stands on, and the command's own name a missing tool blocks with. */
  readonly tool: string
  readonly command: string
  readonly run: string
  readonly applies: (content: string, tree: ReadonlyMap<string, string>) => boolean
}

const always = (): boolean => true

const IMPLIED: ReadonlyArray<Implied> = [
  { manifest: "Cargo.toml", tool: "rust", command: "cargo", run: "cargo test", applies: always },
  { manifest: "build.zig", tool: "zig", command: "zig", run: "zig build test", applies: always },
  { manifest: "go.mod", tool: "go", command: "go", run: "go test ./...", applies: always },
  {
    manifest: "pyproject.toml",
    tool: "python",
    command: "pytest",
    run: "pytest",
    applies: (content, tree) => /\bpytest\b/.test(content) || [...tree.keys()].some((path) => path.startsWith("tests/"))
  }
]

/**
 * The checks a tree's root manifests imply, in manifest order, when `checks` (the tree's workflow and `package.json`
 * checks) hold no workflow check that may run and no root `package.json` test; otherwise none.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const rootManifestChecks = (
  tree: ReadonlyMap<string, string>,
  checks: ReadonlyArray<Check>,
  hostTools: HostTools | undefined
): ReadonlyArray<Check> => {
  const declared = checks.some((check) =>
    check.source === "package.json" || (check.source.startsWith(".github/workflows/") && check.condition !== "no")
  )
  if (declared) return []
  return IMPLIED.flatMap(({ applies, command, manifest, run, tool }): ReadonlyArray<Check> => {
    const content = tree.get(manifest)
    if (content === undefined || !applies(content, tree)) return []
    return [{
      id: `${manifest}#test`,
      cwd: ".",
      run,
      source: manifest,
      job: "test",
      step: "test",
      machine: "local",
      event: "push",
      matrix: canonicalDigest(["matrix", {}]),
      condition: "yes",
      conditionProof: null,
      blocker: hostTools === undefined || tool in hostTools ? null : `missing_tool:${command}`,
      toolchains: [],
      needs: []
    }]
  })
}
