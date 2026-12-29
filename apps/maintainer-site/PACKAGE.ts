/**
 * Targets for the maintainer site: its unit suites.
 *
 * The suites drive the decision queue's server over a real loopback socket,
 * the Markdown renderer and the outline parser, and replay a recorded slice
 * through `jj` history. `test` runs the headless suites (package.json "test"), `queueTest` the decision queue in Chromium.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"
import { Package as mvpPackage } from "../mvp/PACKAGE.ts"

const cwd = "apps/maintainer-site"

/** The server, its renderers, the browser client and the fixtures the suites copy. */
const sources = [
  Smithers.glob("//apps/maintainer-site/*.mjs", { exclude: ["**/*.test.mjs"] }),
  Smithers.glob("//apps/maintainer-site/client/**/*"),
  Smithers.glob("//apps/maintainer-site/test/fixtures/**/*"),
  Smithers.file("//apps/maintainer-site/package.json"),
  Smithers.file("//apps/maintainer-site/markdown.test.mjs"),
  Smithers.file("//apps/maintainer-site/test/build.test.mjs"),
  Smithers.file("//apps/maintainer-site/test/serve.test.mjs"),
  Smithers.file("//apps/maintainer-site/test/outline.test.mjs"),
  Smithers.file("//apps/maintainer-site/test/revision.test.mjs"),
  Smithers.file("//apps/maintainer-site/test/work-metadata.test.mjs")
]

/**
 * The server, Markdown, outline, work-metadata and recorded-revision suites. The revision
 * suite needs the `jj` binary.
 *
 * @since 1.0.0
 * @category test
 */
const test = Smithers.NodeTest({
  runner: Smithers.testSuite([
    "markdown.test.mjs",
    "test/build.test.mjs",
    "test/serve.test.mjs",
    "test/outline.test.mjs",
    "test/revision.test.mjs",
    "test/work-metadata.test.mjs"
  ]),
  srcs: sources,
  cwd
}).provide(mvpPackage.workNotes)

/**
 * The decision queue in Chromium: attachments, line comments, approvals and undo against the real server.
 *
 * @since 1.0.0
 * @category test
 */
const queueTest = Smithers.NodeTest({
  runner: Smithers.testRunner([Smithers.file("//apps/maintainer-site/test/queue-review.test.mjs")]),
  srcs: sources,
  cache: false
})

const bench = Smithers.NodeBench({
  entry: Smithers.file("bench/run.mjs"),
  srcs: [...sources, Smithers.file("bench/run.mjs")],
  cache: true,
  cwd
})

export const Package = Smithers.Package({
  targets: { bench, queueTest, test }
})
