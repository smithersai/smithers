/**
 * Signal: edition, picks, unit and property tests. They use in-memory sites and need no network.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"

const test = Smithers.NodeTest({
  cwd: "apps/signal",
  runner: Smithers.testRunner([
    Smithers.file("test/edition.test.mjs"),
    Smithers.file("test/picks.test.mjs"),
    Smithers.file("test/units.test.mjs"),
    Smithers.file("test/property.test.mjs")
  ]),
  srcs: [
    Smithers.file("signal.mjs"),
    Smithers.file("watch.json"),
    Smithers.file("test/helpers.mjs"),
    Smithers.glob("src/*"),
    Smithers.file("//apps/patterns-site/site/fonts/Geist.woff2"),
    Smithers.file("//apps/patterns-site/site/fonts/GeistMono.woff2")
  ]
})

export const Package = Smithers.Package({ targets: { test } })
