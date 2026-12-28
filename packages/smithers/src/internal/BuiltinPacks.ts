/**
 * The packs this release ships. Each works on text a person pastes, so none
 * asks for a file, a process or the network.
 *
 * @since 1.0.0
 */

import type { Pack } from "@smthrs/registry"
import { Effect } from "effect"
import * as PackBundle from "./PackBundle.ts"

const fixture = (args: string): string => `${JSON.stringify({ input: { args } }, null, 2)}\n`

const prompt = (name: string, flow: string, example: string): readonly [string, ReadonlyArray<Pack.File>] => [name, [
  { path: `flows/${name}/flow.mdx`, contents: flow },
  { path: `flows/${name}/fixtures/example.json`, contents: fixture(example) }
]]

const packs = [
  prompt(
    "explain-failure",
    `---
description: Explain a failing check from its output and name the next step
capabilities: []
---
The text at the end of this message is the output of a failing check. Explain it to the person who has to fix it.

Answer in this order:

1. The first real failure, quoted exactly. Skip failures that only follow from it.
2. The most likely cause, and the lines of the output that show it.
3. The smallest next step that would confirm or fix that cause.

Use only the output you were given. If it does not show the cause, say what is missing and how to get it. Do not claim a
fix works: nothing has been run.
`,
    `FAIL test/total.test.js
  adds the items in a cart
    Expected: 30
    Received: "1020"
      at test/total.test.js:7:23`
  ),
  prompt(
    "release-notes",
    `---
description: Turn a list of changes into release notes for the people who use the project
capabilities: []
---
The text at the end of this message is a list of changes, such as commit subjects or pull request titles. Write release
notes for the people who use the project.

- Group the entries under Breaking, Added, Changed and Fixed. Leave out an empty group.
- Say what a user can now do or has to change, one line each.
- Leave out changes a user cannot notice, and list how many you left out.
- Keep every issue or pull request number you were given. Do not invent one.

If an entry is too vague to describe, put it under "Needs a person" with the question to answer.
`,
    `feat: export reports as CSV (#41)
fix: keep the cursor in place after undo (#44)
refactor: split the parser module
feat!: remove the --legacy flag (#45)`
  )
]

/**
 * The built-in packs by name, validated like any other pack.
 * @since 1.0.0
 * @private
 */
export const all: Effect.Effect<ReadonlyMap<string, PackBundle.Bundle>> = Effect.forEach(
  packs,
  ([name, files]) =>
    Effect.map(PackBundle.make(PackBundle.manifest(name, "1.0.0"), files), (bundle) => [name, bundle] as const)
).pipe(Effect.map((entries) => new Map(entries)), Effect.orDie)
