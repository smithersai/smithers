import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const sha = (s) => createHash("sha256").update(s).digest("hex")
test("five authentic full-file historical reversals fail current behavioral suites", async (t) => {
  const replays = JSON.parse(await readFile(new URL("./historical-replays.json", import.meta.url), "utf8"))
  assert.equal(replays.length, 5)
  const root = await mkdtemp(join(tmpdir(), "buildcli-historical-replay-"))
  try {
    const hook = join(root, "historical-hook.mjs")
    for (const replay of replays) {
      const url = new URL("../../src/" + replay.file, import.meta.url)
      if (process.env.SMITHERS_VALIDATE_REPLAY_SNAPSHOT === "1") {
        assert.equal(
          sha(await readFile(url)),
          replay.currentSha256,
          "current source drifted; regenerate strictly from patches"
        )
      }
      assert.equal(sha(replay.source), replay.preimageSha256)
      const bytes = Buffer.from(replay.source)
      assert.equal(
        createHash("sha1").update(Buffer.from(`blob ${bytes.length}\0`)).update(bytes).digest("hex"),
        replay.historicalObjectId
      )
      const code =
        `import{registerHooks}from'node:module';registerHooks({load(url,context,next){const result=next(url,context);if(url!==${
          JSON.stringify(url.href)
        })return result;process.stderr.write('HISTORICAL_PREIMAGE_APPLIED\\n');return{...result,source:${
          JSON.stringify(replay.source)
        }}}})`
      await writeFile(hook, code)
      const result = spawnSync(process.execPath, [
        "--expose-gc",
        "--import",
        hook,
        "--test",
        fileURLToPath(new URL(`./${replay.suite}.node.test.mjs`, import.meta.url))
      ], {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"))
      })
      const output = result.stdout + result.stderr
      assert.equal(result.signal, null, replay.revision)
      assert.match(output, /HISTORICAL_PREIMAGE_APPLIED/, replay.revision)
      assert.notEqual(result.status, 0, `${replay.revision}: historical regression survived`)
      assert.match(output, /ERR_ASSERTION|AssertionError/, `${replay.revision}: must fail behavior assertion`)
      assert.doesNotMatch(output, /SyntaxError|ERR_MODULE_NOT_FOUND/, replay.revision)
      t.diagnostic(`historical preimage rejected: ${replay.revision}; ${replay.file}; ${replay.preimageSha256}`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
