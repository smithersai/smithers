import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { satisfies } from "semver"

import { readWorkspaceManifests } from "../../../.smithers/flows/release/pack-release.mjs"
import { repoRoot } from "../scripts/workspace-packages.mjs"
import {
  assertEffectPins,
  assertNodeSharedPins,
  effectDeclarations,
  effectLockVersions,
  EXPECTED_EFFECT_VERSION,
  expectedEffectDeclaration,
  nodeSharedPinProblems,
  optionalAdapterPeerProblems,
  SUPPORTED_EFFECT_RANGE,
  UNSUPPORTED_EFFECT_VERSION
} from "./check-single-effect-version.mjs"

const pin = EXPECTED_EFFECT_VERSION
const range = "^" + pin
const manifests = (entries) =>
  new Map(entries.map((manifest, index) => [`packages/fixture-${index}`, { name: `@fixture/${index}`, ...manifest }]))

test("the supported range is the tested release and every later release of its major", () => {
  assert.match(pin, /^\d+\.\d+\.\d+$/, "the tested release is one exact stable version")
  // An adapter a library installs at the tested release peers `effect` from
  // that release up, so a lower floor would promise an install that fails.
  // An exact peer refused every application on a later minor (#4238).
  assert.equal(SUPPORTED_EFFECT_RANGE, range)
  const [major, minor, patch] = pin.split(".").map(Number)
  for (const version of [pin, `${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major}.99.0`]) {
    assert.equal(satisfies(version, SUPPORTED_EFFECT_RANGE), true, version)
  }
  for (const version of [`${major}.${minor}.${patch - 1}`, `${major}.0.5`, `${major + 1}.0.0`, `${major}.${minor + 1}.0-rc.1`]) {
    assert.equal(satisfies(version, SUPPORTED_EFFECT_RANGE), false, version)
  }
  assert.equal(satisfies(UNSUPPORTED_EFFECT_VERSION, SUPPORTED_EFFECT_RANGE), false)
  assert.match(UNSUPPORTED_EFFECT_VERSION, /^4\.0\.0-rc\.\d+$/)
  assert.notEqual(UNSUPPORTED_EFFECT_VERSION, pin)
})

test("dependency-upgrade documentation uses the current Effect cohort", () => {
  const document = readFileSync(join(repoRoot, "RELEASE_SUPPORT.md"), "utf8")
  const policy = document.split("Effect and its adapters are one compatibility unit.")[1]
    ?.split("Keep an exact `effect` version")[0]
  assert.ok(policy, "the current Effect compatibility policy is present")
  const versions = [...policy.matchAll(/`(?:effect@)?([^`]+)`/g)]
    .map(([, value]) => value).filter((value) => /^\d+\.\d+\.\d+/.test(value))
  assert.ok(versions.length >= 5, "the policy specifies tested, peer, adapter, lockfile and install versions")
  assert.deepEqual([...new Set(versions)], [pin], "current dependency and resume guidance uses the tested release")
  assert.match(policy, /same supported/, "reinstalling the same release is distinct from an upgrade")
  assert.match(policy, /upgrade.compatibility guarantee/i, "reinstall guidance does not promise upgrade compatibility")

  const history = document.split("## Reviewing changes before publication")[1]
  assert.ok(history, "the historical migration guidance is present")
  for (const version of ["4.0.0-rc.115", "4.0.5"]) {
    assert.ok(history.includes(version), version)
  }
  assert.match(history, /`Schema\.brand`/, "the historical branded-schema re-keying caveat is retained")
})

test("a published effect peer takes the supported range and every other declaration the tested release", () => {
  const library = { peerDependencies: { effect: range } }
  const executable = { ...library, bin: { cli: "bin.js" } }
  for (const manifest of [library, executable]) {
    assert.equal(expectedEffectDeclaration(manifest, "peerDependencies", "effect"), range)
    // A versioned adapter peer names the adapter the package installs for itself.
    assert.equal(expectedEffectDeclaration(manifest, "peerDependencies", "@effect/sql-pg"), pin)
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const name of ["effect", "@effect/sql-pg"]) {
        assert.equal(expectedEffectDeclaration(manifest, section, name), pin, section + " " + name)
      }
    }
    assert.doesNotThrow(() => assertEffectPins(effectDeclarations(manifest, "fixture")))
    // The exact peer #4238 reported is drift now, in a library and an executable alike.
    assert.throws(
      () => assertEffectPins(effectDeclarations({ ...manifest, peerDependencies: { effect: pin } }, "fixture")),
      /fixture \(peerDependencies\): effect@\d+\.\d+\.\d+ must be \^\d+\.\d+\.\d+$/m
    )
  }
  // A private package is never installed by an application.
  assert.equal(expectedEffectDeclaration({ ...library, private: true }, "peerDependencies", "effect"), pin)
})

test("the checker requires the range in a published effect peer, the tested release in an adapter peer, and refuses every other form", () => {
  const off = ["~" + pin, ">=" + pin, "^4.0.0", "*", UNSUPPORTED_EFFECT_VERSION, "^" + UNSUPPORTED_EFFECT_VERSION]
  const only = (manifest, name) => effectDeclarations(manifest, "fixture").filter((record) => record.name === name)
  assert.doesNotThrow(() => assertEffectPins(only({ peerDependencies: { effect: range } }, "effect")))
  for (const version of [pin, ...off]) {
    const records = only({ peerDependencies: { effect: version } }, "effect")
    assert.equal(records.length, 1, `effect@${version} is read`)
    assert.throws(() => assertEffectPins(records), /fixture \(peerDependencies\): effect@.* must be \^\d+\.\d+\.\d+$/m, version)
  }
  for (const name of ["@effect/sql-pg", "@effect/vitest", "@effect/new-adapter"]) {
    const peers = (version) => only({ peerDependencies: { effect: range, [name]: version } }, name)
    assert.doesNotThrow(() => assertEffectPins(peers(pin)), name)
    for (const version of [range, ...off]) {
      assert.equal(peers(version).length, 1, `${name}@${version} is read`)
      assert.throws(
        () => assertEffectPins(peers(version)),
        new RegExp(`fixture \\(peerDependencies\\): ${name.replace("/", "\\/")}@.* must be ${pin}`),
        `${name}@${version}`
      )
    }
  }
})

test("the checker requires the tested release everywhere else and refuses a range there", () => {
  const owners = [{ peerDependencies: { effect: range } }, { dependencies: { effect: pin } }, { private: true }]
  for (const owner of owners) {
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (
        const name of [
          "effect",
          "@effect/platform-node",
          "@effect/sql-sqlite-node",
          "@effect/sql-pg",
          "@effect/new-adapter"
        ]
      ) {
        const manifest = (version) => ({ ...owner, [section]: { ...owner[section], [name]: version } })
        assert.doesNotThrow(() => assertEffectPins(effectDeclarations(manifest(pin), "fixture")), `${section} ${name}`)
        for (const version of [range, "~" + pin, "4.0.3", "4.0.4", UNSUPPORTED_EFFECT_VERSION, "latest"]) {
          const records = effectDeclarations(manifest(version), "fixture")
            .filter((record) => record.name === name && record.source.includes(section))
          assert.equal(records.length, 1, `${section} ${name}@${version} is read`)
          assert.throws(() => assertEffectPins(records), /must be \d+\.\d+\.\d+\n?$/m, `${section} ${name}@${version}`)
        }
      }
    }
  }
  // An executable's and a private package's peers are exact too.
  for (const owner of [{ dependencies: { effect: pin } }, { private: true, dependencies: { effect: pin } }]) {
    const manifest = (version) => ({ ...owner, peerDependencies: { "@effect/sql-sqlite-node": version } })
    assert.doesNotThrow(() => assertEffectPins(effectDeclarations(manifest(pin), "fixture")))
    assert.throws(() => assertEffectPins(effectDeclarations(manifest(range), "fixture")), /must be \d+\.\d+\.\d+$/m)
  }
})

test("every Effect package is in the family on a stable version, and tooling off the release line is not", () => {
  // The family used to be seven names plus anything carrying `-rc.`, so a
  // stable `@effect/sql-pg` at the wrong version passed unread.
  const adapters = [
    "@effect/sql-pg",
    "@effect/sql-d1",
    "@effect/sql-sqlite-bun",
    "@effect/sql-sqlite-do",
    "@effect/future"
  ]
  const manifest = { devDependencies: Object.fromEntries(adapters.map((name) => [name, "4.0.3"])) }
  assert.deepEqual(effectDeclarations(manifest, "fixture").map((record) => record.name), adapters)
  assert.throws(() => assertEffectPins(effectDeclarations(manifest, "fixture")), /@effect\/sql-pg@4\.0\.3 must be/)
  const lock = adapters.map((name) => `  '${name}@4.0.3':\n`).join("")
  assert.deepEqual(effectLockVersions("packages:\n" + lock, "pnpm").map((record) => record.name), adapters)
  assert.throws(
    () => assertEffectPins(effectLockVersions("packages:\n" + lock, "pnpm")),
    /pnpm-lock\.yaml: @effect\/sql-d1@4\.0\.3/
  )
  // The TypeScript plugin has its own version line.
  assert.deepEqual(effectDeclarations({ devDependencies: { "@effect/language-service": "0.87.2" } }, "fixture"), [])
  assert.deepEqual(effectLockVersions("packages:\n  '@effect/language-service@0.87.2':\n", "pnpm"), [])
})

// npm, pnpm and Bun each resolved @effect/platform-node-shared@4.0.0-rc.118
// under a package shaped like the rejected fixtures (#2398).
test("rejects a platform dependency without an exact node-shared dependency", () => {
  for (const platform of ["@effect/platform-bun", "@effect/platform-node"]) {
    for (
      const manifest of [
        { dependencies: { [platform]: pin, effect: pin } },
        { dependencies: { [platform]: pin, effect: pin }, peerDependencies: { "@effect/platform-node-shared": pin } },
        {
          dependencies: { [platform]: pin },
          peerDependencies: { effect: range, "@effect/platform-node-shared": range }
        },
        { dependencies: { [platform]: pin, effect: pin }, devDependencies: { "@effect/platform-node-shared": pin } },
        { dependencies: { [platform]: pin, "@effect/platform-node-shared": range } },
        { optionalDependencies: { [platform]: pin } }
      ]
    ) {
      const problems = nodeSharedPinProblems(manifests([manifest]))
      assert.equal(problems.length, 1, JSON.stringify(manifest))
      assert.match(
        problems[0],
        new RegExp(
          `${platform.replace("/", "\\/")} without @effect/platform-node-shared at ${
            pin.replaceAll(".", "\\.")
          } in dependencies$`
        )
      )
      assert.throws(
        () => assertNodeSharedPins(manifests([manifest])),
        /leave @effect\/platform-node-shared to a transitive caret range/
      )
    }
  }
})

test("rejects a platform peer without node-shared among its dependencies or peers", () => {
  const library = { "@effect/platform-bun": range, "@effect/platform-node": range, effect: range }
  const message =
    `packages/fixture-0 (@fixture/0): peerDependencies declares @effect/platform-bun and @effect/platform-node without @effect/platform-node-shared at ${pin} in dependencies or ${pin} in peerDependencies`
  assert.deepEqual(nodeSharedPinProblems(manifests([{ peerDependencies: library }])), [message])
  // A library's peer on the shared adapter is the range, like its other peers.
  assert.deepEqual(
    nodeSharedPinProblems(manifests([{ peerDependencies: { ...library, "@effect/platform-node-shared": range } }])),
    [message]
  )
  // An executable pins the platform it asks for, and the shared adapter with it.
  assert.deepEqual(
    nodeSharedPinProblems(manifests([{
      dependencies: { effect: pin },
      peerDependencies: { "@effect/platform-node": pin, "@effect/platform-node-shared": range }
    }])),
    [
      `packages/fixture-0 (@fixture/0): peerDependencies declares @effect/platform-node without @effect/platform-node-shared at ${pin} in dependencies or ${pin} in peerDependencies`
    ]
  )
})

test("accepts the pinned shapes and packages without a platform", () => {
  const accepted = manifests([
    { dependencies: { "@effect/platform-node": pin, "@effect/platform-node-shared": pin, effect: pin } },
    {
      dependencies: { "@effect/platform-bun": pin, "@effect/platform-node": pin, "@effect/platform-node-shared": pin }
    },
    { peerDependencies: { "@effect/platform-node": pin, "@effect/platform-node-shared": pin, effect: pin } },
    {
      peerDependencies: { "@effect/platform-bun": range, effect: range },
      dependencies: { "@effect/platform-node-shared": pin }
    },
    {
      dependencies: { effect: pin },
      peerDependencies: { "@effect/platform-node": pin, "@effect/platform-node-shared": pin }
    },
    { dependencies: { effect: pin }, devDependencies: { "@effect/platform-node": pin } },
    {}
  ])
  assert.deepEqual(nodeSharedPinProblems(accepted), [])
  assert.doesNotThrow(() => assertNodeSharedPins(accepted))
})

test("every published workspace package pins node-shared where it declares a platform", () => {
  const published = readWorkspaceManifests(repoRoot)
  assert.ok(published.size > 0)
  assert.deepEqual(nodeSharedPinProblems(published), [])
  const cli = [...published.values()].find((manifest) => manifest.name === "@smthrs/cli")
  assert.equal(cli.dependencies["@effect/platform-node-shared"], undefined)
  assert.equal(cli.devDependencies["@effect/platform-node-shared"], pin)
  assert.ok(cli.smthrs.privateEffectAdapters.includes("@effect/platform-node-shared"))
})

test("every published workspace manifest follows the declaration policy", () => {
  const published = readWorkspaceManifests(repoRoot)
  const records = [...published].flatMap(([directory, manifest]) => effectDeclarations(manifest, directory))
  assert.ok(records.length > 100, `${records.length} Effect declarations is too few to be the published set`)
  assert.doesNotThrow(() => assertEffectPins(records))
  const peers = records.filter((record) => record.source.endsWith("(peerDependencies)"))
  // Libraries and executables alike accept the supported range; no exact effect peer remains (#4238).
  const effectPeers = peers.filter((record) => record.name === "effect")
  assert.equal(effectPeers.length, published.size - 1, "every published runtime package except the notice")
  assert.deepEqual([...new Set(effectPeers.map((record) => record.version))], [range])
  // The only versioned adapter peers are the drivers the CLI installs for itself.
  assert.deepEqual(
    peers.filter((record) => record.name !== "effect").map((record) => [record.source, record.name, record.version]).sort(),
    ["@effect/sql-pg", "@effect/sql-sqlite-node"].map((name) => ["packages/smithers (peerDependencies)", name, pin])
  )
})

// Measured on npm 11.17 and pnpm 11.25 against a registry serving 4.1.1 and
// 4.2.0, with the optional peer on a transitive package. A caret: npm
// --strict-peer-deps loads the newest adapter and refuses an application on the
// tested release. An exact version: pnpm --strict-peer-dependencies refuses an
// application on 4.2.0 that selects the 4.2.0 adapter. No version: all eight
// installs pass (#4238).
test("optional Effect adapters state no version", () => {
  const meta = { peerDependenciesMeta: { "@effect/sql-pg": { optional: true }, vitest: { optional: true } } }
  for (const version of [pin, range, "*"]) {
    const peerDependencies = { effect: range, vitest: "5.0.0", "@effect/sql-pg": version }
    const problems = optionalAdapterPeerProblems(manifests([{ ...meta, peerDependencies }]))
    assert.deepEqual(problems, [
      `packages/fixture-0 (@fixture/0): optional peer @effect/sql-pg@${version} must state no version: name it in peerDependenciesMeta alone`
    ])
  }
  const accepted = manifests([
    // An optional peer outside the Effect family is another rule.
    { peerDependenciesMeta: { vitest: { optional: true } }, peerDependencies: { effect: range, vitest: "^5.0.0" } },
    { ...meta, peerDependencies: { effect: range, vitest: "5.0.0" } },
    // A required adapter peer, a package without an Effect peer, and a private package are other rules.
    { peerDependencies: { effect: range, "@effect/sql-pg": pin } },
    { dependencies: { effect: pin }, peerDependencies: { "@effect/sql-pg": pin }, ...meta },
    { private: true, peerDependencies: { "@effect/sql-pg": pin }, ...meta }
  ])
  assert.deepEqual(optionalAdapterPeerProblems(accepted), [])
  assert.deepEqual(optionalAdapterPeerProblems(readWorkspaceManifests(repoRoot)), [])
  const optional = [...readWorkspaceManifests(repoRoot).values()].flatMap((manifest) =>
    Object.entries(manifest.peerDependenciesMeta ?? {})
      .filter(([name, entry]) => name.startsWith("@effect/") && entry.optional === true)
      .map(([name]) => manifest.name + " " + name)
  )
  assert.deepEqual(optional.sort(), [
    "@smthrs/database @effect/sql-pg",
    "@smthrs/database @effect/sql-sqlite-node",
    "@smthrs/engine-store @effect/sql-pg",
    "@smthrs/kernel @effect/vitest",
    "@smthrs/testing @effect/vitest"
  ])
})
