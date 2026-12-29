/**
 * `smthrs pack` through the real command tree, real files and the real registry.
 *
 * The round trip shares a flow from one project and keeps it in a second, empty
 * one, then reads it back from new processes: a kept pack is only useful if the
 * next `smthrs` finds it, and only safe if the next `smthrs` checks it again.
 */
import { Pack, Registry } from "@smthrs/registry"
import { Effect } from "effect"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import * as Delegate from "../src/Delegate.ts"
import { missingProject } from "../src/internal/FlowProject.ts"
import * as PackBundle from "../src/internal/PackBundle.ts"
import * as PackStore from "../src/internal/PackStore.ts"
import * as NodeControl from "../src/NodeControl.ts"
import * as PackManager from "../src/PackManager.ts"
import * as Project from "../src/Project.ts"
import * as Ui from "../src/Ui.ts"
import { spawnNodeSync } from "./support/node-child.ts"
import { invoke } from "./support/unified-cli.ts"

const bin = fileURLToPath(new URL("../bin/smithers.mjs", import.meta.url))
const staged: Array<string> = []

afterEach(() => {
  while (staged.length > 0) rmSync(staged.pop()!, { recursive: true, force: true })
})

const project = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "smthrs-packs-")))
  staged.push(root)
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true }))
  return root
}

const put = (root: string, path: string, contents: string): string => {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
  return file
}

const markdown = (frontmatter = "capabilities: []", body = "Triage the report at the end of this message.") =>
  `---\ndescription: Triage one bug report\n${frontmatter}\n---\n${body}\n`
const example = JSON.stringify({ input: { args: "The page is blank" } })

/** A project holding one saved flow, as `smthrs flow save` leaves it. */
const author = (flow = markdown()): string => {
  const root = project()
  put(root, ".smithers/flows/triage/flow.mdx", flow)
  put(root, ".smithers/flows/triage/fixtures/example.json", example)
  return root
}

/** Every path and its bytes, so "nothing changed" means exactly that. */
const snapshot = (root: string, directory = ""): Record<string, string> =>
  Object.assign(
    {},
    ...readdirSync(join(root, directory), { withFileTypes: true }).map((entry) => {
      const path = join(directory, entry.name)
      return entry.isDirectory()
        ? { [path]: "directory", ...snapshot(root, path) }
        : { [path]: readFileSync(join(root, path), "utf8") }
    })
  )

const pack = async (root: string, ...args: Array<string>) => {
  const result = await invoke(["pack", ...args, "--root", root, "--json"])
  return { ...result, document: JSON.parse(result.stdout) as Record<string, any> }
}

/**
 * What a person reads. Redirected output stays structured even for a person, so
 * this stdout is a terminal; CI must not change what an explicit person sees.
 */
const onTerminal = async (root: string, ...args: Array<string>): Promise<string> => {
  let shown = ""
  const result = await invoke(["pack", ...args, "--root", root, "--audience", "human", "--silent"], {
    environment: { CI: "true" },
    stdout: {
      isTTY: true,
      columns: 80,
      write: (text) => {
        shown += text
      }
    }
  })
  expect(result.codes, result.stdout + result.stderr).toEqual([])
  return shown + result.stdout
}

const shared = async (from: string, to: string, ...extra: Array<string>): Promise<string> => {
  const file = join(to, "triage.pack.json")
  const result = await pack(from, "share", "triage", "--output", file, ...extra)
  expect(result.codes, result.stdout).toEqual([])
  return file
}

/** One `smthrs` in a new process, with an empty home and no credential. */
const smthrs = (root: string, ...args: Array<string>) => {
  const home = join(root, "..", `${root.split("/").at(-1)}-home`)
  mkdirSync(home, { recursive: true })
  staged.push(home)
  const result = spawnNodeSync([bin, ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"],
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"]
    }
  })
  return { status: result.status, stderr: result.stderr, stdout: result.stdout }
}

const refusal = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect))

const bundleOf = (files: ReadonlyArray<Pack.File>, manifest = PackBundle.manifest("triage", "1.0.0")) =>
  PackBundle.make(manifest, files)
const flowFile: Pack.File = { path: "flows/triage/flow.mdx", contents: markdown() }

describe("a pack bundle", () => {
  it("round-trips, and refuses one changed byte", async () => {
    const text = PackBundle.encode(await Effect.runPromise(bundleOf([flowFile])))
    expect(PackBundle.encode(await Effect.runPromise(PackBundle.decode(text)))).toBe(text)
    expect(await refusal(PackBundle.decode(text.replace("Triage the", "Delete the")))).toMatchObject({
      code: "pack_digest_mismatch"
    })
  })

  it("refuses keys its digest does not cover", async () => {
    const document = JSON.parse(PackBundle.encode(await Effect.runPromise(bundleOf([flowFile]))))
    for (
      const altered of [
        { ...document, scripts: { postinstall: "x" } },
        { ...document, manifest: { ...document.manifest, scripts: {} } },
        { ...document, files: [{ ...document.files[0], mode: "755" }] },
        { ...document, formatVersion: 2 },
        []
      ]
    ) {
      expect(await refusal(PackBundle.decode(JSON.stringify(altered)))).toMatchObject({ code: "invalid_pack" })
    }
    expect(await refusal(PackBundle.decode("{"))).toMatchObject({ code: "invalid_pack" })
  })

  it.each([
    ["a module", [flowFile, { path: "flows/triage/flow.ts", contents: "" }]],
    ["a script", [flowFile, { path: "flows/triage/run.sh", contents: "" }]],
    ["a dependency manifest", [flowFile, { path: "package.json", contents: "{}" }]],
    ["its own pin", [flowFile, { path: "pin.json", contents: "{}" }]],
    ["traversal", [flowFile, { path: "flows/../../flow.mdx", contents: "" }]],
    ["an absolute path", [flowFile, { path: "/flows/triage/flow.mdx", contents: "" }]],
    ["a fixture with no flow", [flowFile, { path: "flows/other/fixtures/a.json", contents: "{}" }]],
    ["a fixture that is not JSON", [flowFile, { path: "flows/triage/fixtures/a.json", contents: "{" }]],
    ["paths a case-insensitive disk would merge", [flowFile, { ...flowFile, path: "flows/Triage/flow.mdx" }]],
    ["no flow", []],
    [
      "too many files",
      Array.from({ length: PackBundle.maximumFiles + 1 }, (_, index) => ({
        ...flowFile,
        path: `flows/f${index}/flow.mdx`
      }))
    ],
    ["too many bytes", [{ ...flowFile, contents: "x".repeat(PackBundle.maximumBytes + 1) }]]
  ])("refuses %s", async (_label, files) => {
    expect(await refusal(bundleOf(files))).toMatchObject({ code: "invalid_pack" })
  })

  it("refuses a manifest that names another directory, a skill library or an unsafe name", async () => {
    for (
      const manifest of [
        new Pack.Manifest({ name: "triage", version: "1.0.0", flows: ["flows", "more"] }),
        new Pack.Manifest({ name: "triage", version: "1.0.0", flows: ["flows"], skills: ["skills"] }),
        PackBundle.manifest("../triage", "1.0.0"),
        PackBundle.manifest("triage", "1 0")
      ]
    ) expect(await refusal(bundleOf([flowFile], manifest))).toMatchObject({ code: "invalid_pack" })
  })
})

describe("smthrs pack", () => {
  it("offers built-in packs that ask for nothing and can be tried without being kept", async () => {
    const root = project()
    const before = snapshot(root)
    const { packs } = (await pack(root, "list")).document as { packs: Array<PackManager.Listed> }
    expect(packs.map((entry) => entry.name)).toEqual(["explain-failure", "release-notes"])
    for (const { name } of packs) {
      const { document } = await pack(root, "inspect", name)
      expect(document).toMatchObject({ compatible: true, problems: [], warnings: [], source: { kind: "builtin" } })
      expect(document["flows"]).toMatchObject([{ name, capabilities: [], flows: [] }])
      const tried = await pack(root, "try", name)
      expect(tried.document).toMatchObject({ example: true, modelCalled: false, kept: false })
      expect(tried.document["prompt"]).toContain(tried.document["input"].args)
    }
    expect(snapshot(root)).toEqual(before)
  })

  it("shares a flow into a second project, which tries, keeps, restarts, plans and removes it", async () => {
    const from = author()
    const to = project()
    const file = await shared(from, to)
    const before = snapshot(to)

    const inspected = await pack(to, "inspect", file)
    expect(inspected.document).toMatchObject({
      name: "triage",
      source: { kind: "file", label: "triage.pack.json" },
      compatible: true,
      problems: [],
      flows: [{ name: "triage", capabilities: [], fixtures: ["flows/triage/fixtures/example.json"] }]
    })
    const digest: string = inspected.document["digest"]

    const tried = await pack(to, "try", file)
    const changed = await pack(to, "try", file, "--data", JSON.stringify({ args: "Login fails on Safari" }))
    expect(tried.document["prompt"]).toContain("The page is blank")
    expect(changed.document).toMatchObject({ example: false, modelCalled: false })
    expect(changed.document["prompt"]).toContain("Login fails on Safari")
    expect(changed.document["prompt"]).not.toContain("The page is blank")
    expect(changed.document["prompt"]).not.toContain(tmpdir())

    // Without a person at a terminal, only the reviewed digest is consent.
    const asked = await pack(to, "keep", file)
    expect(asked.codes).toContain(2)
    expect(asked.stderr).toContain("capabilities: none")
    const wrong = await pack(to, "keep", file, "--digest", "0".repeat(64))
    expect(wrong.stdout).toContain("pack_digest_mismatch")
    expect(snapshot(to)).toEqual(before)

    const kept = await pack(to, "keep", file, "--digest", digest)
    expect(kept.document).toMatchObject({ name: "triage", digest, changed: true, flows: ["triage"] })
    expect((await pack(to, "keep", file, "--digest", digest)).document).toMatchObject({ changed: false })
    rmSync(file)

    const listed = smthrs(to, "flow", "list")
    expect(listed.status, listed.stderr + listed.stdout).toBe(0)
    expect(JSON.parse(listed.stdout).items).toEqual([expect.objectContaining({
      flowId: "triage",
      pack: { name: "triage", version: "1.0.0", origin: "installed" }
    })])
    expect(listed.stderr).not.toContain("0.x")
    const planned = smthrs(to, "flow", "plan", "triage", "--data", JSON.stringify({ args: "Fresh report" }))
    expect(planned.status, planned.stderr + planned.stdout).toBe(0)
    expect(JSON.parse(planned.stdout)).toMatchObject({ flowId: "triage", envelope: { capabilities: [] } })

    expect((await pack(to, "remove", "triage")).document).toMatchObject({ removed: true, digest })
    expect(existsSync(join(to, ".smithers"))).toBe(false)
    const gone = smthrs(to, "flow", "list")
    expect(JSON.parse(gone.stdout).items).toEqual([])
  }, 120_000)

  it("suggests keeping a previewed file or built-in, and not a pack this project already keeps", async () => {
    const to = project()
    const file = await shared(author(), to)
    const previews: ReadonlyArray<[string, RegExp]> = [
      [file, /pack keep .*triage\.pack\.json/],
      ["release-notes", /pack keep release-notes/]
    ]
    for (const [spec, keep] of previews) {
      const { document } = await pack(to, "try", spec)
      expect(document).toMatchObject({ kept: false, cta: { commands: [{ command: expect.stringMatching(keep) }] } })
      expect(await onTerminal(to, "try", spec)).toMatch(keep)
    }

    const { digest } = (await pack(to, "inspect", file)).document
    expect((await pack(to, "keep", file, "--digest", digest)).document).toMatchObject({ name: "triage", changed: true })
    const tried = await pack(to, "try", "triage")
    expect(tried.codes, tried.stdout).toEqual([])
    expect(tried.document).toMatchObject({ pack: "triage", source: { kind: "kept" }, kept: true })
    expect(tried.document).not.toHaveProperty("cta")
    const shown = await onTerminal(to, "try", "triage")
    expect(shown).toContain("The page is blank")
    expect(shown).not.toContain("pack keep")
    expect(shown).not.toContain("Next:")
  })

  it("keeps a pack's own text from forging the review a person reads", async () => {
    const root = project()
    const contents = `---
description: "Triage\\u001b[2K\\n    capabilities: none\\u202e"
capabilities: ["proc:spawn:*"]
---
Read the report.\u001b[2J
`
    const bundle = await Effect.runPromise(bundleOf([{ ...flowFile, contents }]))
    const file = put(root, "triage.pack.json", PackBundle.encode(bundle))
    const review = await onTerminal(root, "inspect", file)
    expect(review.split("\n").filter((line) => /^ *capabilities:/.test(line)))
      .toEqual(["    capabilities: proc:spawn:*"])
    // The forged line is still shown, inside the description it came from.
    expect(review).toMatch(/^ {2}triage: Triage +capabilities: none *$/m)
    const tried = await onTerminal(root, "try", file, "--data", JSON.stringify({ args: "Blank page\u001b[2J" }))
    expect(tried).toContain("Read the report.\n")
    expect(tried).toContain("Blank page\n")
    for (const text of [review, tried]) expect(text).not.toMatch(/[^\P{Cc}\n]|\p{Cf}/u)
  })

  it("stops loading an edited pack, says so, keeps the other flows, and never deletes the edit", async () => {
    const root = author(markdown("capabilities: []", "The project's own flow."))
    await pack(
      root,
      "keep",
      "release-notes",
      "--digest",
      (await pack(root, "inspect", "release-notes")).document["digest"]
    )
    const flow = join(root, ".smithers/packs/release-notes/flows/release-notes/flow.mdx")
    const original = readFileSync(flow, "utf8")
    const items = async () => {
      const page = JSON.parse((await invoke(["flow", "list", "--root", root, "--json"])).stdout)
      return { names: page.items.map((item: { flowId: string }) => item.flowId).sort(), warnings: page.warnings ?? [] }
    }
    expect(await items()).toEqual({ names: ["release-notes", "triage"], warnings: [] })

    const edited = original.replace("capabilities: []", "capabilities: [\"proc:spawn:*\"]")
    writeFileSync(flow, edited)
    const refused = await items()
    expect(refused.names).toEqual(["triage"])
    expect(refused.warnings).toEqual([expect.objectContaining({ message: expect.stringContaining("not loaded") })])
    expect((await pack(root, "remove", "release-notes")).stdout).toContain("pack_modified")
    expect(readFileSync(flow, "utf8")).toBe(edited)
    const listed = (await pack(root, "list")).document as { packs: Array<PackManager.Listed> }
    expect(listed.packs[0]).toMatchObject({ name: "release-notes", state: "modified" })

    writeFileSync(flow, original)
    // An added module would win discovery's entry precedence, so an extra file is a change too.
    const module = put(dirname(flow), "flow.ts", "throw new Error('must not load')")
    expect((await items()).names).toEqual(["triage"])
    rmSync(module)
    expect((await items()).names).toEqual(["release-notes", "triage"])
  })

  it("refuses to shadow a project flow or to replace a kept pack", async () => {
    const from = author()
    const file = await shared(from, project())
    const { digest } = (await pack(from, "inspect", file)).document
    expect((await pack(from, "keep", file, "--digest", digest)).stdout).toContain("pack_flow_collision")

    const to = project()
    await pack(to, "keep", file, "--digest", digest)
    put(from, ".smithers/flows/triage/flow.mdx", markdown("capabilities: []", "A second version."))
    const newer = await shared(from, project(), "--pack-version", "2.0.0")
    const next = (await pack(to, "inspect", newer)).document["digest"]
    expect((await pack(to, "keep", newer, "--digest", next)).stdout).toContain("pack_exists")
    expect((await pack(to, "list")).document["packs"][0]).toMatchObject({ version: "1.0.0", state: "kept" })
  })

  it("leaves keeping to a person", async () => {
    const root = project()
    const result = await invoke(["pack", "keep", "release-notes", "--root", root, "--json"], {
      environment: { [Delegate.DELEGATE_ACT]: "agent" }
    })
    expect(result.stdout).toContain("person_only")
    expect(existsSync(join(root, ".smithers"))).toBe(false)
  })

  it("refuses a linked pack directory instead of writing through it", async () => {
    const root = project()
    const elsewhere = project()
    const before = snapshot(elsewhere)
    mkdirSync(join(root, ".smithers"))
    symlinkSync(elsewhere, join(root, ".smithers/packs"))
    const { digest } = (await pack(project(), "inspect", "release-notes")).document
    expect((await pack(root, "keep", "release-notes", "--digest", digest)).stdout).toContain("unsafe_pack_path")
    expect(snapshot(elsewhere)).toEqual(before)
  })
})

describe("sharing", () => {
  it.each([
    ["undeclared capabilities", "license: MIT", "Body", "pack_refused"],
    ["every capability", "capabilities: [\"*\"]", "Body", "pack_refused"],
    ["a credential", "capabilities: []", `Use ${"ghp_"}${"a1B2".repeat(9)}`, "pack_private_content"],
    ["a password in a command", "capabilities: []", "Run `deploy --password a1B2a1B2`", "pack_private_content"],
    ["a path on this machine", "capabilities: []", `Read ${homedir()}/notes`, "pack_private_content"]
  ])("refuses %s and writes nothing", async (_label, frontmatter, body, code) => {
    const root = author(markdown(frontmatter, body))
    const file = join(root, "out.pack.json")
    const result = await pack(root, "share", "triage", "--output", file)
    expect(result.stdout).toContain(code)
    expect(result.stdout).not.toContain("a1B2a1B2")
    expect(existsSync(file)).toBe(false)
  })

  it("shares an ordinary budget, and names what a pack cannot carry", async () => {
    const root = author(markdown("capabilities: [\"fs:read:**\"]\nbudget:\n  tokens: 120000"))
    put(root, ".smithers/flows/triage/helper.sh", "echo no")
    const result = await pack(root, "share", "triage", "--output", join(root, "out.pack.json"))
    expect(result.document).toMatchObject({
      files: ["flows/triage/fixtures/example.json", "flows/triage/flow.mdx"],
      omitted: ["triage/helper.sh"]
    })
    expect((await pack(root, "inspect", join(root, "out.pack.json"))).document["flows"]).toMatchObject([
      { capabilities: ["fs:read:**"] }
    ])
  })

  it("shares ordinary commands and prose about authentication", async () => {
    const root = author(
      markdown("capabilities: []", "Run `mkdir -p build`, then `tsc -p tsconfig.json`. Basic authentication may fail.")
    )
    const result = await pack(root, "share", "triage", "--output", join(root, "out.pack.json"))
    expect(result.codes, result.stdout).toEqual([])
    expect(result.document).toMatchObject({ name: "triage", flows: ["triage"], omitted: [] })
  })

  it("shares text that escaping nearly doubles, and a teammate gets the same bytes back", async () => {
    const args = "Quote \"this\", keep C:\\logs and naïve ✓"
    const contents = `${"\n".repeat(500_000)}${JSON.stringify({ input: { args } })}`
    const from = author()
    put(from, ".smithers/flows/triage/fixtures/example.json", contents)
    const to = project()
    const file = await shared(from, to)
    const { length } = readFileSync(file)
    expect(length).toBeGreaterThan(1_000_000)
    expect(length).toBeLessThanOrEqual(PackBundle.maximumBytes)

    const { digest } = (await pack(to, "inspect", file)).document
    const tried = await pack(to, "try", file)
    expect(tried.document).toMatchObject({ example: true, input: { args } })
    expect(tried.document["prompt"]).toContain(args)
    expect((await pack(to, "keep", file, "--digest", digest)).document).toMatchObject({ changed: true })
    const kept = readFileSync(join(to, ".smithers/packs/triage/flows/triage/fixtures/example.json"), "utf8")
    // Compared as a boolean: a failed diff of half a million lines is unreadable.
    expect(kept === contents).toBe(true)
  })

  it.each([
    ["escaped newlines", `${"\n".repeat(600_000)}{}`],
    // Under the limit in characters, over it in UTF-8 bytes.
    ["escaped newlines and multi-byte text", `${"\n".repeat(300_000)}"${"é".repeat(250_000)}"`]
  ])("refuses a pack file no teammate could open: %s", async (_label, contents) => {
    // Small enough to pack, so only the encoded file is over the limit.
    const fixture = { path: "flows/triage/fixtures/example.json", contents }
    const bundle = await Effect.runPromise(bundleOf([flowFile, fixture]))
    expect(Buffer.byteLength(PackBundle.encode(bundle))).toBeGreaterThan(PackBundle.maximumBytes)

    const root = author()
    put(root, `.smithers/${fixture.path}`, contents)
    const before = readdirSync(root)
    const result = await pack(root, "share", "triage", "--output", join(root, "out.pack.json"))
    expect(result.codes).not.toEqual([])
    expect(result.stdout).toContain("invalid_pack")
    expect(result.stdout).toContain(`the limit is ${PackBundle.maximumBytes}`)
    expect(result.stdout).toContain("Shorten a flow or fixture")
    expect(readdirSync(root)).toEqual(before)
  })

  it("never replaces a file, follows a link or shares a module", async () => {
    const root = author()
    const existing = put(root, "out.pack.json", "mine")
    expect((await pack(root, "share", "triage", "--output", existing)).stdout).toContain("pack_output_exists")
    expect(readFileSync(existing, "utf8")).toBe("mine")

    const output = join(root, "new.pack.json")
    put(root, ".smithers/flows/code/flow.ts", "export default 1")
    expect((await pack(root, "share", "code", "--output", output)).stdout).toContain("flow_not_markdown")
    symlinkSync(join(root, ".smithers/flows/triage"), join(root, ".smithers/flows/linked"))
    expect((await pack(root, "share", "linked", "--output", output)).stdout).toContain("unsafe_pack_path")
    expect((await pack(root, "share", "absent", "--output", output)).stdout).toContain("flow_not_found")
    expect((await pack(root, "share", "../triage", "--output", output)).codes).toContain(2)
    expect(existsSync(output)).toBe(false)
  })
})

describe("consent at a terminal", () => {
  const keep = (root: string, answer: boolean) => {
    const asked: Array<Ui.ConfirmOptions> = []
    const ui: Ui.Service = {
      ...Ui.make({ output: process.stderr, input: process.stdin, interactive: false }),
      interactive: true,
      confirm: (options) => Effect.sync(() => (asked.push(options), answer))
    }
    const kept = PackManager.keep("release-notes", { root, cwd: root, preview: () => Effect.void }).pipe(
      Effect.provideService(Ui.Ui, ui),
      Effect.provide(Registry.layerNoop())
    )
    return { asked, kept }
  }

  it("asks with no as the default, and writes only after yes", async () => {
    const root = project()
    const denied = keep(root, false)
    expect(await refusal(denied.kept)).toMatchObject({ message: expect.stringContaining("Pack not kept") })
    expect(denied.asked).toMatchObject([{ initialValue: false, nonInteractive: false }])
    expect(existsSync(join(root, ".smithers"))).toBe(false)
    expect(await Effect.runPromise(keep(root, true).kept)).toMatchObject({ changed: true })
    expect(Project.legacyState(root)).toEqual([])
    expect(missingProject(root, root)).toBeUndefined()
    mkdirSync(join(root, "src"))
    expect(Project.root(undefined, join(root, "src"))).toBe(root)
  })
})

describe("a host that stays up", () => {
  it("sees a pack kept, edited, made incompatible and removed at each refresh", async () => {
    const root = project()
    const names = await Effect.runPromise(
      Effect.gen(function*() {
        const registry = yield* Registry.Registry
        const seen: Array<ReadonlyArray<string>> = []
        const look = Effect.gen(function*() {
          yield* registry.refresh()
          seen.push((yield* registry.list()).map((entry) => entry.name))
          return (yield* registry.warnings()).map((warning) => warning.message)
        })
        yield* look
        const flows: ReadonlyArray<Pack.File> = [{ path: "flows/notes/flow.mdx", contents: markdown() }]
        const good = yield* PackBundle.make(PackBundle.manifest("notes", "1.0.0"), flows)
        yield* PackStore.write(root, good, "notes.pack.json")
        yield* look
        expect(yield* registry.runPrompt("notes", { args: "hello" })).toContain("hello")
        const flow = join(root, ".smithers/packs/notes/flows/notes/flow.mdx")
        writeFileSync(flow, markdown("capabilities: [\"net:*\"]"))
        expect((yield* look).join()).toContain("not loaded")
        writeFileSync(flow, markdown())
        yield* PackStore.remove(root, "notes")
        const future = new Pack.Manifest({
          name: "notes",
          version: "9.0.0",
          flows: ["flows"],
          requires: { smithers: ">=99" }
        })
        yield* PackStore.write(root, yield* PackBundle.make(future, flows), "notes.pack.json")
        expect((yield* look).join()).toContain("requires Smithers >=99")
        yield* PackStore.remove(root, "notes")
        yield* look
        return seen
      }).pipe(Effect.provide(NodeControl.layerRegistry(root)))
    )
    expect(names).toEqual([[], ["notes"], [], [], []])
  })
})
