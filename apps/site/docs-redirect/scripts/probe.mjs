/**
 * Live acceptance probe for the retired docs-site redirect (T-DOC-04, #3510):
 * sampled `<slug>.smithers.sh` URLs (site roots, both legacy aliases, deep
 * pages the published @smthrs/flows README links, the API page and a path that
 * names no page) must answer 301 with the Location that
 * .smithers/flows/docs-sync/package-docs.mjs computes, and that Location must answer 200 on
 * GitHub. The agent host's root is the agent page. FLOWS_STUDIO_ENABLED, read
 * as the deploy reads it, says whether the flows host's root is the Flows
 * site. Network only; it changes nothing.
 *
 *   FLOWS_STUDIO_ENABLED=true node apps/site/docs-redirect/scripts/probe.mjs
 */
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"
import { expectedLocation } from "../../../../.smithers/flows/docs-sync/package-docs.mjs"
import { flowsStudio } from "../src/deploymentConfig.ts"

/** [URL, slug, page path it names (null: none, so the docs folder)] */
export const cases = [
  ["https://agent.smithers.sh/", "agent", "/"],
  ["https://agent.smithers.sh/quickstart/", "agent", "/quickstart/"],
  ["https://flow.smithers.sh/", "flow", "/"],
  ["https://flows.smithers.sh/", "flows", "/"],
  ["https://flows.smithers.sh/quickstart/", "flows", "/quickstart/"],
  ["https://flows.smithers.sh/installation/", "flows", "/installation/"],
  ["https://flows.smithers.sh/reference/api/", "flows", "/reference/api/"],
  ["https://flows.smithers.sh/guides/stand-up-a-node-runtime/", "flows", "/guides/stand-up-a-node-runtime/"],
  ["https://flows.smithers.sh/time-travel/quickstart/", "flows", "/time-travel/quickstart/"],
  ["https://flows.smithers.sh/no-such-page/", "flows", null],
  ["https://engine.smithers.sh/concepts/retries/", "engine", "/concepts/retries/"],
  ["https://smithers-patterns.smithers.sh/", "smithers-patterns", "/"],
  ["https://smithers-sync.smithers.sh/", "smithers-sync", "/"]
]

if (import.meta.main) {
  const studio = Effect.runSync(flowsStudio)
  let failures = 0
  for (const [url, slug, path] of cases) {
    try {
      const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) })
      if (slug === "agent" && path === "/") {
        assert.equal(response.status, 200)
        assert.match(await response.text(), /<title>Smithers Agent/)
        console.log(`PASS ${url} -> Smithers Agent`)
        continue
      }
      if (slug === "flows" && path === "/" && studio) {
        assert.equal(response.status, 200)
        assert.match(await response.text(), /<title>Smithers Flows/)
        console.log(`PASS ${url} -> Flows`)
        continue
      }
      assert.equal(response.status, 301, `status ${response.status}`)
      const location = expectedLocation(slug, path)
      assert.equal(response.headers.get("location"), location, "location")
      const target = await fetch(location, { redirect: "manual", signal: AbortSignal.timeout(15000) })
      assert.equal(target.status, 200, `${location} answered ${target.status}`)
      console.log(`PASS ${url} -> ${location}`)
    } catch (error) {
      failures++
      console.error(`FAIL ${url}: ${error.cause?.code ?? error.message}`)
    }
  }
  console.log(`${cases.length - failures} pass; ${failures} fail`)
  process.exitCode = failures ? 1 : 0
}
