import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { splitWith } from "../../src/decompose/Split.vibe"
import { files } from "../../src/generate/index.vibe"
import { readHere } from "../../src/inventory/index.vibe"
import { run } from "../../src/replay/index.vibe"
import { commit, git, remove, temporary } from "../cli/repo.ts"
import { options, parts } from "./TestParts.vibe"

it("refuses a selected variant on another system even when its prerequisite can run here", async ({ onTestFinished }) => {
  const root = temporary("variant")
  onTestFinished(() => remove(root))
  const [here, elsewhere, system] = process.platform === "darwin"
    ? ["macos-latest", "ubuntu-latest", "Linux"]
    : ["ubuntu-latest", "macos-latest", "macOS"]
  git(root, "init", "--quiet", "--initial-branch=main")
  commit(root, "matrix", {
    ".github/workflows/ci.yml": `
on: push
jobs:
  prepare:
    runs-on: ${here}
    steps:
      - run: echo ready
  test:
    needs: prepare
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [${here}, ${elsewhere}]
    steps:
      - run: echo tested
`
  })
  const result = await Effect.runPromise(
    run(
      { root, commits: 1, modes: ["normal"], only: ["ci.yml:test"], variant: { os: elsewhere } },
      { ...parts("none"), read: readHere, files }
    ).pipe(Effect.provide(NodeServices.layer), Effect.flip)
  )
  expect(result.code).toBe("unsupported")
  expect(result.message).toContain("no CI step that runs on a change has a target on this machine")
  expect(result.message).toContain(`ci.yml:test  runs only on ${system}`)
  expect(result.message).not.toContain("ci.yml:prepare")
})

it.skipIf(process.platform !== "linux")(
  "runs a native Bun job in order and stops on install failure",
  async ({ onTestFinished }) => {
    const root = temporary("bun-workflow")
    const bin = temporary("bun-tools")
    onTestFinished(() => {
      vi.unstubAllEnvs()
      remove(root)
      remove(bin)
    })
    vi.stubEnv("PATH", bin + ":" + process.env.PATH)
    writeFileSync(
      join(bin, "bun"),
      `#!/bin/sh
set -eu
case "$*" in
  i)
    test ! -e installed
    if [ -n "\${BUN_INSTALL_CACHE_DIR:-}" ]; then
      test -d "$BUN_INSTALL_CACHE_DIR"
      if test -f "$BUN_INSTALL_CACHE_DIR/installed"; then echo warm; else echo cold; fi >> "$0.log"
      touch "$BUN_INSTALL_CACHE_DIR/installed"
      if test -f replace; then
        mv "$BUN_INSTALL_CACHE_DIR" "$PWD/moved"
        ln -s "$PWD/moved" "$BUN_INSTALL_CACHE_DIR"
      fi
    fi
    test ! -e fail || exit 7
    touch installed ;;
  "run lint")
    test -f installed
    test -z "\${BUN_INSTALL_CACHE_DIR:-}"
    test ! -e lint-fail || exit 9 ;;
  *) exit 8 ;;
esac
`,
      { mode: 0o755 }
    )
    git(root, "init", "--quiet", "--initial-branch=main")
    commit(root, "native", {
      "package.json": JSON.stringify({ scripts: { lint: "biome check --write" } }),
      ".github/workflows/check.yml": `
on: push
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest
      - run: bun i
      - run: bun run lint
  elsewhere:
    runs-on: windows-latest
    steps:
      - run: echo elsewhere
`
    })
    commit(root, "replace downloads with a link", { replace: "yes" })
    git(root, "rm", "replace")
    commit(root, "break lint", { "lint-fail": "yes" })
    commit(root, "break install", { fail: "yes" })
    const report = await Effect.runPromise(
      run(
        { root, commits: 4, modes: ["normal"], trial: true },
        { ...parts("none"), read: readHere, files, decompose: splitWith() }
      ).pipe(Effect.provide(Layer.provideMerge(options, NodeServices.layer)))
    )
    expect(report.commits.map((row) => row.normal.counts)).toEqual([
      { hit: 0, ran: 2, failed: 0, skipped: 0 },
      { hit: 0, ran: 2, failed: 0, skipped: 0 },
      { hit: 0, ran: 1, failed: 1, skipped: 0 },
      { hit: 0, ran: 0, failed: 1, skipped: 1 }
    ])
    expect(report.mismatches).toBe(0)
    // Without isolated mounts every retry needs a fresh install. Neither
    // the directory nor a replacement symlink survives the machine.
    expect(readFileSync(join(bin, "bun.log"), "utf8")).toBe("cold\n".repeat(6))
  },
  30000
)
