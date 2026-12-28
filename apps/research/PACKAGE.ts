/**
 * Offline research tests: the tree, the answer ledger, quote checks, the Worker in workerd and the local command.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"

const test = Smithers.NodeTest({
  cwd: "apps/research",
  runtime: Smithers.Runtime.Node({ version: ">=26.15.1", imports: ["vibelang/register"] }),
  runner: Smithers.testRunner([
    Smithers.file("test/tree.test.ts"),
    Smithers.file("test/quote.test.ts"),
    Smithers.file("test/ledger.test.ts"),
    Smithers.file("test/answers.test.ts"),
    Smithers.file("test/cli.test.ts"),
    Smithers.file("test/cloudflare.test.ts")
  ]),
  srcs: [
    Smithers.file("package.json"),
    Smithers.file("tsconfig.json"),
    Smithers.glob("src/**/*.ts"),
    Smithers.glob("local/**/*.ts"),
    Smithers.glob(".smithers/flows/**/*.ts")
  ]
})

export const Package = Smithers.Package({ targets: { test } })
