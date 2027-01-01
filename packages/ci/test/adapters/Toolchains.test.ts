import { describe, expect, it } from "@effect/vitest"
import { satisfiedBy, satisfies, toolOf, versionIn } from "../../src/adapters/Toolchains.ts"

describe("version requests the host's tools satisfy (UR-03)", () => {
  it("reads the version each tool reports", () => {
    expect(versionIn("v24.22.2")).toBe("24.22.2")
    expect(versionIn("go version go1.26.0 darwin/arm64")).toBe("1.26.0")
    expect(versionIn("Python 3.11.2")).toBe("3.11.2")
    expect(versionIn("rustc 1.85.0-nightly (abc 2025-01-01)")).toBe("1.85.0-nightly")
    expect(versionIn("openjdk version \"21\" 2023-09-19")).toBe("21")
    expect(versionIn("no version here")).toBeNull()
  })

  it("names the tool each setup action establishes", () => {
    expect(["actions/setup-node", "dtolnay/rust-toolchain", "mlugg/setup-zig", "astral-sh/setup-uv"].map(toolOf))
      .toEqual(["node", "rust", "zig", "uv"])
    expect(toolOf("actions/checkout")).toBeNull()
  })

  it("matches majors, minors, exact versions and wildcards by prefix", () => {
    const node = (spec: string, host = "24.22.2") => satisfies("node", spec, host)
    expect(["24", "24.x", "24.*", "24.X.x", "v24", "24.22", "24.22.2", "x", "*", "=24"].map((spec) => node(spec)))
      .toEqual(Array.from({ length: 10 }, () => true))
    expect(["22", "24.21", "24.22.1", "2", "24.22.2.1", ""].map((spec) => node(spec))).toEqual(
      Array.from({ length: 6 }, () => false)
    )
  })

  it("matches comparators, caret, tilde and alternatives as node-semver does", () => {
    const at = (spec: string, host: string) => satisfies("node", spec, host)
    expect([at(">=20", "24.0.0"), at(">= 20", "20.0.0"), at(">=25", "24.9.9")]).toEqual([true, true, false])
    expect([at(">24", "24.9.0"), at(">24", "25.0.0"), at(">24.1.2", "24.1.3"), at(">24.1.2", "24.1.2")])
      .toEqual([false, true, true, false])
    expect([at("<25", "24.9.9"), at("<24", "24.0.0"), at("<=24", "24.9.9"), at("<=24", "25.0.0")])
      .toEqual([true, false, true, false])
    expect([at("<=24.1.2", "24.1.2"), at("<=24.1.2", "24.1.3")]).toEqual([true, false])
    expect([at("^24", "24.5.0"), at("^24", "25.0.0"), at("^24.2", "24.1.0"), at("^0.2.3", "0.2.9")])
      .toEqual([true, false, false, true])
    expect([at("^0.2.3", "0.3.0"), at("^0.0.3", "0.0.4"), at("^0", "0.9.0"), at("^0", "1.0.0")])
      .toEqual([false, false, true, false])
    expect([at("~24", "24.9.0"), at("~24", "25.0.0"), at("~24.22", "24.22.9"), at("~24.22", "24.23.0")])
      .toEqual([true, false, true, false])
    expect([at("~24.22.1", "24.22.0"), at(">=20 <23", "22.1.0"), at(">=20 <23", "24.0.0")]).toEqual([
      false,
      true,
      false
    ])
    expect([at("20 || 24", "24.1.0"), at("20 || 22", "24.1.0"), at(">=x", "1.0.0"), at(">x", "1.0.0")]).toEqual([
      true,
      false,
      true,
      false
    ])
  })

  it("reads Node's LTS names, Rust's stable and Go's go prefix, and refuses what it cannot check", () => {
    expect([satisfies("node", "lts/*", "24.1.0"), satisfies("node", "lts", "22.0.0")]).toEqual([true, true])
    expect([satisfies("node", "lts/*", "25.0.0"), satisfies("node", "lts/*", "16.0.0")]).toEqual([false, false])
    expect([satisfies("node", "lts/krypton", "24.1.0"), satisfies("node", "lts/jod", "24.1.0")]).toEqual([true, false])
    expect(satisfies("node", "lts/unknown", "24.1.0")).toBe(false)
    expect(satisfies("python", "lts/*", "3.11.0")).toBe(false)
    expect([satisfies("rust", "stable", "1.83.0"), satisfies("rust", "stable", "1.85.0-nightly")]).toEqual([
      true,
      false
    ])
    expect([satisfies("go", "go1.26", "1.26.0"), satisfies("go", "1.26", "1.26.3")]).toEqual([true, true])
    for (const spec of ["latest", "node", "nightly", "3.13t", "pypy3.10", "1.2 - 2.3", "24.x.y", ">=", "^"]) {
      expect(satisfies("node", spec, "24.22.2")).toBe(false)
    }
    expect(satisfies("node", "24", "unknown")).toBe(false)
    // A host that reports only a major compares as that major's first release.
    expect([satisfies("java", ">=17", "21"), satisfies("java", "21", "21"), satisfies("java", "<21", "21")]).toEqual([
      true,
      true,
      false
    ])
  })

  it("satisfies a request only through a known tool, a version input or a version file the tree holds", () => {
    const host = { node: "24.22.2", go: "1.26.0", ruby: "3.3.0", python: "3.11.2" }
    const tree = new Map([
      [".nvmrc", "# pinned\nv24.22\n"],
      [".tool-versions", "nodejs 24.22.2\ngolang 1.25.0\n"],
      ["go.mod", "module m\n\ngo 1.22\n\ntoolchain go1.26.0\n"],
      ["old/go.mod", "module m\n\ngo 1.26\n"],
      ["bare/go.mod", "module m\n"],
      ["package.json", JSON.stringify({ volta: { node: "24.22.2" }, engines: { node: ">=18" } })],
      ["engines/package.json", JSON.stringify({ engines: { node: ">=18" } })],
      ["none/package.json", JSON.stringify({})],
      ["bad/package.json", "{"],
      [".ruby-version", "3.3.0\n"],
      ["big/.nvmrc", "blob:0123"],
      ["empty/.nvmrc", "\n# nothing\n"]
    ])
    const ok = (action: string, request: string) => satisfiedBy(action, request, tree, host)
    expect(ok("actions/setup-node", "node-version-file=./.nvmrc")).toBe(true)
    expect(ok("actions/setup-node", "node-version-file=.tool-versions")).toBe(true)
    expect(ok("actions/setup-go", "go-version-file=.tool-versions")).toBe(false)
    expect(ok("actions/setup-python", "python-version-file=.tool-versions")).toBe(false)
    expect(ok("actions/setup-go", "go-version-file=go.mod")).toBe(true)
    expect(ok("actions/setup-go", "go-version-file=old/go.mod")).toBe(true)
    expect(ok("actions/setup-go", "go-version-file=bare/go.mod")).toBe(false)
    expect(ok("actions/setup-node", "node-version-file=package.json")).toBe(true)
    expect(ok("actions/setup-node", "node-version-file=engines/package.json")).toBe(true)
    expect(ok("actions/setup-node", "node-version-file=none/package.json")).toBe(false)
    expect(ok("actions/setup-node", "node-version-file=bad/package.json")).toBe(false)
    expect(ok("actions/setup-go", "go-version-file=package.json")).toBe(false)
    expect(ok("ruby/setup-ruby", "ruby-version=.ruby-version")).toBe(true)
    expect(ok("ruby/setup-ruby", "ruby-version=3.3")).toBe(true)
    expect(ok("actions/setup-node", "node-version-file=big/.nvmrc")).toBe(false)
    expect(ok("actions/setup-node", "node-version-file=empty/.nvmrc")).toBe(false)
    expect(ok("actions/setup-node", "node-version-file=missing")).toBe(false)
    expect(ok("actions/setup-node", "node-version=22\n24")).toBe(false)
    expect(ok("actions/setup-python", "python-version=3.11,3.12")).toBe(false)
    expect(ok("actions/setup-node", "architecture=x64")).toBe(false)
    expect(ok("actions/setup-java", "java-version=21")).toBe(false)
    expect(ok("actions/cache", "version=1")).toBe(false)
    expect(satisfiedBy("actions/setup-node", "node-version=24", tree, undefined)).toBe(false)
  })
})
