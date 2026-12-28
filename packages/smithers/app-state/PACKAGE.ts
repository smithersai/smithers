import { Smithers } from "@smthrs/targets"

/** Plan tree, chat and synchronization model tests, including differential traces. */
const test = Smithers.Vitest({
  tests: [Smithers.glob("test/**/*.test.ts")],
  sources: [
    Smithers.glob("src/**"),
    Smithers.glob("test/**"),
    Smithers.file("package.json"),
    // The receipt test digests the model the receipt came from.
    ...[
      "Main.lean",
      "Oracle/Canonical.lean",
      "SmithersState/Basic.lean",
      "SmithersState/Chat.lean",
      "SmithersState/Machine.lean",
      "SmithersState/PlanTree.lean",
      "SmithersState/Sync.lean",
      "digest.mjs",
      "lakefile.lean",
      "lean-toolchain"
    ].map((file) => Smithers.file(`//lean/smithers-state/${file}`))
  ],
  config: Smithers.file("vitest.config.ts"),
  environment: "node",
  passWithNoTests: false,
  cwd: "packages/smithers/app-state"
})

export const Package = Smithers.Package({ targets: { test } })
