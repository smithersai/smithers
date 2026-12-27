import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it.each(["examples/quickstart.vibe", "test/quickstart.test.vibe"])(
  "links to %s in the checklist for adding an error code",
  (file) => {
    const guide = readFileSync(new URL("../docs/guides/add-an-error-code.md", import.meta.url), "utf8")
    expect(guide).toContain(`(../../${file})`)
  }
)
