/**
 * The scheduled reliability workflow keeps its signal campaign reproducible.
 *
 * The `signal-state-machine` job in `.github/workflows/reliability.yml` must
 * record its rotating seed, preserve histories and results even on failure,
 * verify the evidence is complete, and prove mutation sensitivity.
 *
 * Run it with `node --test packages/repo-targets/contracts/reliability-workflow.test.mjs`.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { it } from "node:test"

import { evaluateExpression, interpolate, parseWorkflow } from "../../../.smithers/flows/release/release-rehearsal.mjs"
import { repoRoot as root } from "../scripts/workspace-packages.mjs"
import { advisoryFlags } from "./workflow-jobs.mjs"

it("scheduled durable histories retain reproducible seeds and operation artifacts", () => {
  const workflow = parseWorkflow(readFileSync(join(root, ".github/workflows/reliability.yml"), "utf8"))
  assert.ok(workflow.on.schedule[0].cron)
  const job = workflow.jobs["signal-state-machine"]
  const steps = job.steps
  const campaign = steps.find((step) => step.name === "Run generated durable histories")
  assert.match(campaign.run, /@smthrs\/control exec vitest run test\/SignalInboxModel\.test\.ts/)
  assert.match(campaign.env.SMITHERS_FUZZ_ARTIFACT_DIR, /reliability-artifacts/)
  const seed = steps.find((step) => step.name === "Select and record reproducible campaign").run
  assert.match(seed, /SMITHERS_FUZZ_SEED=/)
  assert.match(seed, /SMITHERS_FUZZ_CASES=50/)
  assert.match(seed, /SMITHERS_FUZZ_STEPS=500/)
  const artifact = steps.find((step) => step.name === "Preserve history and seed evidence")
  assert.equal(artifact.if, "always()")
  assert.match(artifact.with.path, /reliability-results\.json/)
  assert.match(artifact.with.path, /reliability-artifacts/)
  assert.equal(artifact.with["if-no-files-found"], "error")
  assert.match(steps.find((step) => step.name === "Verify complete campaign evidence").run, /smthrs flow start bench\/signal-campaign --data '\{"directory":"reliability-artifacts"\}' --wait/)
  assert.match(steps.find((step) => step.name === "Prove signal transition mutation sensitivity").run, /check-signal-mutations\.mjs/)
  assert.deepEqual(advisoryFlags(job), [])
})

it("scheduled run lifecycle histories retain the rotating seed and shrunk case", () => {
  const workflow = parseWorkflow(readFileSync(join(root, ".github/workflows/reliability.yml"), "utf8"))
  const job = workflow.jobs["run-lifecycle-state-model"]
  const steps = job.steps
  const seed = steps.find((step) => step.name === "Select and record reproducible campaign")
  assert.match(seed.env.REQUESTED_SEED, /inputs\.seed/)
  assert.match(seed.run, /SMITHERS_FUZZ_SEED=/)
  assert.match(seed.run, /SMITHERS_FUZZ_CASES=\d+/)
  assert.match(seed.run, /SMITHERS_FUZZ_STEPS=\d+/)
  const campaign = steps.find((step) => step.name === "Run generated run lifecycle histories")
  assert.match(campaign.run, /@smthrs\/engine-store exec vitest run test\/RunLifecycleModel\.test\.ts/)
  assert.match(campaign.env.SMITHERS_FUZZ_ARTIFACT_DIR, /reliability-artifacts/)
  assert.match(steps.find((step) => step.name === "Verify campaign evidence").run, /run-lifecycle-\$\{seed\}\.json/)
  const artifact = steps.find((step) => step.name === "Preserve seed and shrunk case")
  assert.equal(artifact.if, "always()")
  assert.match(artifact.with.path, /reliability-artifacts/)
  assert.equal(artifact.with["if-no-files-found"], "error")
  assert.deepEqual(advisoryFlags(job), [])
})

// R2-Neon-D3-007: the nightly matrix held the reference host, whose every case
// is refused, so each scheduled run ended red.
it('durability runs nightly on Linux and reference execution refuses before branch tools', () => {
  const workflow = parseWorkflow(readFileSync(join(root, '.github/workflows/reliability.yml'), 'utf8'))
  const job = workflow.jobs['e2e-faults']
  // A scheduled run has no inputs: `inputs.campaign` is empty.
  assert.deepEqual(faultHosts(job, {}), ['linux'])
  assert.deepEqual(faultHosts(job, { campaign: '' }), ['linux'])
  assert.deepEqual(faultHosts(job, { campaign: 'faults-reference' }), ['reference'])
  assert.equal(job.strategy['fail-fast'], false)
  const refusal = job.steps.findIndex((step) => step.name === 'Refuse unapproved reference-host execution')
  const build = job.steps.findIndex((step) => step.name === 'Install native smithers-jj-export')
  assert.ok(refusal >= 0 && refusal < build)
  assert.equal(job.steps[refusal].if, "matrix.host == 'reference'")
  assert.match(job.steps[refusal].run, /C-SEC-02/)
  assert.match(job.steps[refusal].run, /approved main-bundle provenance/)
  const suite = job.steps.find((step) => step.name === 'Exclusive fault matrix')
  assert.match(suite.run, /--jobs 1/)
  // One tier runs nightly: the release gate's matrix. The long tier ran the
  // old Go backend's cases and left with it on 2026-10-21.
  assert.deepEqual(job.strategy.matrix.tier, ['release'])
  assert.match(suite.if, /matrix\.tier == 'release'/)
  assert.equal(job.steps.find((step) => step.name === 'Long fault tier'), undefined)
  assert.equal(job['timeout-minutes'], 60)
  // The runner passes a case only the host bootstrap environment, so a value
  // the workflow set never reached a case; the fault target declares its own.
  assert.equal(job.services, undefined)
  assert.equal(job.env, undefined)
  assert.equal(suite.env?.SMITHERS_TEST_DATABASE_URL, undefined)
  assert.doesNotMatch(JSON.stringify(job), /SMITHERS_FAULT_POSTGRES_BIN|postgresql-18\.0\.tar|faultsLong/)
  assert.doesNotMatch(suite.run, /known-red/)
  assert.doesNotMatch(JSON.stringify(job), /secrets\./)
  const ci = parseWorkflow(readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8'))
  assert.equal(ci.jobs['e2e-faults'], undefined)
})

// Reuse the rehearsal's GitHub expression evaluator; the runner's fromJSON
// converts its selected literal into the matrix array.
function faultHosts(job, inputs) {
  const expression = job.strategy.matrix.host.match(/^\$\{\{ fromJSON\((.*)\) \}\}$/)
  assert.ok(expression, "fault host selection must use fromJSON")
  return JSON.parse(evaluateExpression(expression[1], { inputs }))
}

it("manual Linux faults run only the existing fault job and keep nightly campaigns", () => {
  const workflow = parseWorkflow(readFileSync(join(root, ".github/workflows/reliability.yml"), "utf8"))
  const choice = workflow.on.workflow_dispatch.inputs.campaign
  assert.equal(choice.type, "choice")
  assert.equal(choice.default, "all")
  assert.deepEqual(choice.options, ["all", "faults-linux", "faults-reference"])
  const allJobs = ["coverage-campaign", "benchmark-observations", "sync-long-soak", "signal-state-machine",
    "run-lifecycle-state-model", "jj-native-wasm-abi", "e2e-faults"]
  assert.deepEqual(Object.keys(workflow.jobs).sort(), [...allJobs].sort())
  for (const [inputs, expectedJobs, expectedHosts] of [
    [{}, allJobs, ["linux"]],
    [{ campaign: "all" }, allJobs, ["linux"]],
    [{ campaign: "faults-linux" }, ["e2e-faults"], ["linux"]],
    [{ campaign: "faults-reference" }, ["e2e-faults"], ["reference"]]
  ]) {
    const selected = Object.entries(workflow.jobs).filter(([, job]) => {
      if (!job.if) return true
      const expression = job.if.match(/^\$\{\{ (.*) \}\}$/)
      assert.ok(expression)
      return evaluateExpression(expression[1], { inputs })
    }).map(([name]) => name)
    assert.deepEqual(selected.sort(), [...expectedJobs].sort())
    assert.deepEqual(faultHosts(workflow.jobs["e2e-faults"], inputs), expectedHosts)
  }
  const group = (inputs) => interpolate(workflow.concurrency.group, { github: { ref: "refs/heads/main" }, inputs })
  assert.equal(group({}), group({ campaign: "all" }))
  assert.notEqual(group({ campaign: "faults-linux" }), group({}))
  assert.notEqual(group({ campaign: "faults-reference" }), group({ campaign: "faults-linux" }))
  assert.equal(workflow.concurrency["cancel-in-progress"], false)
  assert.equal(workflow.permissions.contents, "read")
  assert.deepEqual(advisoryFlags(workflow.jobs["e2e-faults"]), [])
})

it("the nightly product report consumes the scheduled measurement before artifact upload", () => {
  const workflow = parseWorkflow(readFileSync(join(root, ".github/workflows/reliability.yml"), "utf8"))
  const steps = workflow.jobs["benchmark-observations"].steps
  const index = steps.findIndex(step => step.run?.includes(".agents/uphill/product/run.ts"))
  const measurement = steps.findIndex(step => step.run?.includes("flow start bench/gate"))
  assert.ok(measurement >= 0 && index > measurement)
  assert.match(steps[index].run, /reliability-artifacts\/bench\/product "\$GITHUB_SHA" reliability-artifacts\/bench\/result.json/)
  const upload = steps.findIndex(step => step.uses?.startsWith("actions/upload-artifact@"))
  assert.match(steps[index].run, /vibelang --noEmit -p \.agents\/uphill\/product/)
  const browser = steps.findIndex(step => step.run?.includes(".agents/uphill/product/browser.mjs"))
  assert.ok(browser > index && upload > browser)
  assert.match(steps[browser].run, /playwright install .*chromium/)
  assert.equal(steps[upload].if, "always()")
  assert.equal(steps[upload].with.path, "reliability-artifacts/bench/**")
})

it("measures each campaign module and refuses a report with missing sources", () => {
  const workflow = parseWorkflow(readFileSync(join(root, ".github/workflows/reliability.yml"), "utf8"))
  const job = workflow.jobs["coverage-campaign"]
  assert.deepEqual(advisoryFlags(job), [])
  const { steps } = job
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))
  assert.equal(checkout.with["fetch-depth"], 0)
  assert.equal(checkout.with["persist-credentials"], false)
  const init = steps.findIndex((step) => step.run === "jj git init --colocate")
  const check = steps.find((step) => step["working-directory"] === ".smithers/flows/test/coverage-campaign")
  assert.ok(init >= 0 && init < steps.indexOf(check))
  assert.equal(check.if, undefined)
  const run = check.run.replaceAll("\\\n", " ").replace(/\s+/g, " ").trim()
  assert.ok(run.startsWith("node --import=vibelang/register --test --test-concurrency=1 --experimental-test-coverage "))
  assert.ok(run.includes('--test-reporter=lcov --test-reporter-destination="$RUNNER_TEMP/campaign.info" '))
  for (const metric of ["lines", "branches", "functions"]) {
    assert.ok(run.includes(`--test-coverage-${metric}=100 `))
  }
  const sources = ["campaign.mjs", "io.mjs", "main.mjs", "report.mjs", "flow.ts"]
  for (const source of sources) assert.ok(run.includes(`--test-coverage-include=${source} `))
  assert.ok(run.endsWith(
    ` ./*.test.mjs for source in ${sources.join(" ")} do grep -Fx "SF:$source" "$RUNNER_TEMP/campaign.info" || exit 1 done`
  ))
  const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  assert.equal(upload.with.path, "${{ runner.temp }}/campaign.info")
  assert.equal(upload.with["if-no-files-found"], "error")
})
