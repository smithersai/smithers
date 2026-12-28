import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { assert, it } from "vitest"
import * as Core from "../src/core/Core.ts"

it("keeps the saved UI setting when the UI does not build", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "debugger-ui-"))
  const core = Core.make({
    dataDir,
    hostId: "test",
    onUi: () => Promise.reject(new Error("the build failed"))
  })
  try {
    const failure = await core.commands["ui/set"]!({ enabled: true }).then(() => undefined, (error: Error) => error.message)
    assert.strictEqual(failure, "the build failed")
    assert.isFalse(core.store.config().ui)
  } finally {
    await core.close()
    fs.rmSync(dataDir, { force: true, recursive: true })
  }
})
