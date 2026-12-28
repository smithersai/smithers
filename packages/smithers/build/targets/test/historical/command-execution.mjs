import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join, posix } from "node:path"
import { test } from "node:test"
import * as Exec from "../../src/Exec.ts"
import * as Input from "../../src/Input.ts"
import { fixtures, lint, scriptPlan } from "./commands.mjs"
import { workspace } from "./discovery.mjs"

test("rooted source and config resolve independently while relative patterns keep the tool cwd", () => {
  for (const { dirs, config, source } of fixtures()) {
    const cwd = dirs.join("/") || "."
    const patterns = [config, source].map((parts) => "//" + parts.join("/"))
    const argv = lint(cwd, ...patterns)
    for (const [i, value] of [argv[1], argv[4]].entries()) {
      assert.equal(value, Input.rootRelative(cwd, patterns[i]))
      assert.equal(posix.resolve("/workspace", cwd, value), "/workspace/" + patterns[i].slice(2))
    }
  }
})

test("ESLint reads exactly both selected files under the declared config and reports the intended violation", () =>
  workspace(async (root, write) => {
    const eslint = join(dirname(createRequire(import.meta.url).resolve("eslint/package.json")), "bin/eslint.js")
    await write("config/eslint.config.mjs", "export default [{rules:{\"no-debugger\":\"error\"}}]\n")
    for (const cwd of [".", "packages/my app", "one/δ/three"]) {
      const prefix = cwd === "." ? "" : cwd + "/"
      const file = prefix + "selected/lib/example.js"
      await write(file)
      await write(prefix + "local/a.js")
      await write(prefix + "other/ignore.js", "debugger\n")
      const argv = lint(cwd, "//config/eslint.config.mjs", "//" + prefix + "selected/**/*.js")
      for (const violations of [0, 1]) {
        if (violations) await write(file, "debugger\n")
        const res = spawnSync(process.execPath, [eslint, ...argv, "--format", "json"], {
          cwd: join(root, cwd),
          encoding: "utf8",
          timeout: 30000
        })
        assert.ifError(res.error)
        assert.equal(res.status, violations, res.stderr)
        const files = JSON.parse(res.stdout)
        assert.deepEqual(
          files.map((f) => f.filePath).sort(),
          [join(root, file), join(root, prefix, "local/a.js")].sort()
        )
        assert.deepEqual(
          files.flatMap((f) => f.messages.map((m) => [f.filePath, m.ruleId])),
          violations ? [[join(root, file), "no-debugger"]] : []
        )
      }
    }
  }))

test("only the final extension controls the interpreter for generated Shell.Test plans", () => {
  for (const { file } of fixtures()) {
    assert.equal(
      scriptPlan(file)[0],
      file.endsWith(".bash") ? "/bin/bash" : file.endsWith(".sh") ? "/bin/sh" : Exec.runtimeBinToken
    )
  }
})

test(
  "the planned shell runs scripts with positional arguments intact",
  { skip: process.platform === "win32" },
  () =>
    workspace(async (root, write) => {
      for (
        const [file, program] of [
          ["space dir/run.bash", "args=(\"$@\")\nprintf \"<%s>\" \"${args[@]}\"\n"],
          ["space dir/run.sh", "printf \"<%s>\" \"$@\"\n"]
        ]
      ) {
        await write(file, program)
        const [command, , ...args] = scriptPlan(file)
        const result = spawnSync(command, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 })
        assert.ifError(result.error)
        assert.equal(result.status, 0, result.stderr || result.signal || undefined)
        assert.equal(result.stdout, "<a b><><--last>")
      }
    })
)
