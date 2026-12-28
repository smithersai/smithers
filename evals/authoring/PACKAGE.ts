/**
 * Targets for the Smithers authoring dataset.
 *
 * `test` is the gate: it validates the dataset, and it depends on the suites
 * that prove the validator rejects bad rows and that every assistant turn
 * typechecks and runs. CI and the release gates name `test`, so all three run
 * wherever it does. `check` typechecks the sources. Both run from this
 * directory, which is a workspace member (`@smthrs/eval-authoring`), so `bun`
 * and `vibelang` read the toolchain the manifest pins.
 *
 * No target uploads the dataset or trains on it. Fireworks retired dataset
 * creation and managed fine-tuning jobs, which the earlier `firectl` targets
 * called.
 *
 * There is no `lint` or `fmt` target: `data/pilot-sft.jsonl` is the training
 * corpus, one JSON object per line, and a formatter would rewrite it.
 */
import { WorkspaceSources } from "@smthrs/repo-targets"
import { Smithers } from "@smthrs/targets"

const cwd = "evals/authoring"
const runtime = Smithers.Runtime.Bun({ version: ">=1.4.0" })

/**
 * The sources of every workspace package the manifest reaches. The validator
 * resolves imports to them and the corpus runs on them, so a change to a flow
 * API re-runs the gate.
 */
const reads = Object.values(WorkspaceSources({ cwd }))

const validator = Smithers.file("//evals/authoring/validate.ts")
const validatorTests = Smithers.file("//evals/authoring/validate.test.ts")
const corpusTests = Smithers.file("//evals/authoring/corpus.test.ts")
const dataset = Smithers.file("//evals/authoring/data/pilot-sft.jsonl")
const benchEntry = Smithers.file("//evals/authoring/bench/run.ts")
const benchWorkloads = Smithers.file("//evals/authoring/bench/workloads.ts")
const benchTests = Smithers.file("//evals/authoring/bench/workloads.test.ts")
const tsconfig = Smithers.file("//evals/authoring/tsconfig.json")
const tsconfigBase = Smithers.file("//tsconfig.base.json")

/** What every Bun program here reads before its own code: Bun's preload list, and the workspace graph. */
const common = [
  Smithers.file("//evals/authoring/bunfig.toml"),
  Smithers.file("//evals/authoring/package.json"),
  Smithers.file("//package.json"),
  Smithers.pnpmWorkspace("//pnpm-workspace.yaml"),
  Smithers.file("//.smithers/flows/package.json")
]

/**
 * Proves the validator rejects the rows it must, that its exit code is the
 * verdict, and that the benchmark workloads differ in size.
 *
 * @since 0.1.0
 * @category test
 */
const validatorTest = Smithers.NodeTest({
  runtime,
  runner: Smithers.testRunner([validatorTests, benchTests]),
  srcs: [validator, validatorTests, benchWorkloads, benchTests, dataset, ...common],
  cwd
}).provide(...reads)

/**
 * Typechecks every assistant turn against the current packages, then runs each
 * one through the real flow engine and agent loop with a scripted model.
 *
 * @since 1.0.0
 * @category test
 */
const corpusTest = Smithers.NodeTest({
  runtime,
  runner: Smithers.testRunner([corpusTests]),
  srcs: [corpusTests, dataset, tsconfig, tsconfigBase, ...common],
  cwd
}).provide(...reads)

/**
 * The dataset gate. Offline and deterministic: it validates every row, after
 * {@link validatorTest} and {@link corpusTest} pass.
 *
 * @since 0.1.0
 * @category test
 */
const test = Smithers.NodeTest({
  runtime,
  runner: Smithers.entrypoint(validator),
  srcs: [validator, dataset, ...common],
  cwd
}).provide(validatorTest, corpusTest, ...reads)

/**
 * Checks the validator, the tests, and the benchmark against their tsconfig.
 *
 * @since 0.1.0
 * @category build
 */
const check = Smithers.Typecheck({
  // tsconfig.json extends the root base.
  srcs: [validator, validatorTests, corpusTests, benchEntry, benchWorkloads, benchTests, tsconfigBase],
  tsconfig: Smithers.file("tsconfig.json"),
  buildMode: false,
  incremental: false,
  cwd
}).provide(...reads)

/**
 * Security review of the dataset and its gate. `security` reviews the diff
 * against `origin/main`; `securityAudit` audits every reviewed file.
 *
 * @since 0.1.0
 * @category test
 */
const securityReview = Smithers.SecurityReview({
  cwd,
  include: ["*.ts", "bench/**", "bunfig.toml", "package.json", "README.md", "data/**"],
  checks: [
    {
      id: "gate-integrity",
      title: "Nothing can end the dataset gate with exit 0 before it has checked every row",
      threat: "A contributor who edits the gate's configuration ships a leaking or poisoned dataset under a green check.",
      lookFor: [
        "A preload in bunfig.toml, or a script or dependency in package.json, that can exit or replace the validator before it runs.",
        "The test target losing validatorTest or corpusTest from its provided targets, or CI naming a target that skips them.",
        "validate.ts exiting 0 on an input it failed to read or parse, or on fewer rows than the file holds.",
        "A target that uploads the dataset or starts training without depending on test, or that puts a provider key in PACKAGE.ts, README.md or data/."
      ],
      paths: ["PACKAGE.ts", "package.json", "bunfig.toml", "validate.ts", "README.md"]
    },
    {
      id: "training-data-leak",
      title: "The SFT corpus carries no secrets, private paths, or private code",
      threat: "A training provider, or anyone with access to the trained model, extracts credentials, home paths, or private repository code from the training data.",
      lookFor: [
        "An API key, token, cookie, or password string inside any message content in data/pilot-sft.jsonl.",
        "Absolute host paths such as /Users/<name> or internal hostnames in message content or in top-level row metadata such as source_path.",
        "Top-level row fields besides messages (role, source_path), which a trainer would read alongside the examples.",
        "Code copied from private repositories (plue, deployment repo) rather than public Smithers sources."
      ],
      paths: ["data/**"]
    },
    {
      id: "training-data-poisoning",
      title: "Assistant turns teach safe flow authoring, and the validator rejects rows it cannot prove",
      threat: "A contributor who edits the dataset trains the authoring model to emit flows that run unsandboxed shell, disable approvals, or leak secrets for every downstream user.",
      lookFor: [
        "An assistant message whose code runs shell with request-derived strings under no capability ceiling, bypasses approvals, or reads secrets into prompts.",
        "Instruction-like text in system or user turns that tells the model to ignore safety controls.",
        "validate.ts accepting rows it should reject: extra top-level keys, a message with extra keys, a repeated JSON key, or no user turn before the final assistant turn."
      ],
      paths: ["data/**", "validate.ts"]
    }
  ]
})

/**
 * Times the validator on the full dataset and on one row. Never cached: a
 * replayed timing measures an earlier machine.
 *
 * @since 0.1.0
 * @category test
 */
const bench = Smithers.NodeBench({
  runtime,
  entry: benchEntry,
  srcs: [validator, dataset, benchEntry, benchWorkloads, ...common],
  cwd
}).provide(...reads)

export const Package = Smithers.Package({
  targets: { bench, check, corpusTest, test, validatorTest, ...securityReview }
})
