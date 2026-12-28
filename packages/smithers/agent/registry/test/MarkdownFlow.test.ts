import * as CoreMarkdown from "@smthrs/core/Markdown"
import { Flow as Durable } from "@smthrs/flow"
import { Context, Duration, Option, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Descriptor from "../src/Descriptor.ts"
import * as MarkdownFlow from "../src/MarkdownFlow.ts"

const provenance = new Descriptor.Provenance({ source: "test", root: "/flows" })

const fromMarkdown = (text: string, overrides: Partial<MarkdownFlow.FromMarkdownOptions> = {}) =>
  MarkdownFlow.fromMarkdown({
    text,
    path: "/flows/review/SKILL.md",
    baseDirectory: "/flows/review",
    naming: "frontmatter",
    name: Option.some("review"),
    dirBasename: "review",
    provenance,
    ...overrides
  })

describe("MarkdownFlow", () => {
  it("loads a minimal SKILL.md descriptor", () => {
    const result = fromMarkdown("---\nname: review\ndescription: Review a pull request\n---\nUse the available tools.")
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor).toMatchObject({
      name: "review",
      description: "Review a pull request",
      body: { _tag: "Markdown", path: "/flows/review/SKILL.md" },
      input: { _tag: "MarkdownArgs" },
      output: { _tag: "MarkdownOutput" },
      flows: [],
      capabilities: ["*"],
      effects: {
        reads: ["**"],
        writes: ["**"],
        mode: "expected",
        onConflict: "serialize",
        tier: "irreversible"
      },
      modelInvocable: true,
      frontmatter: { name: "review", description: "Review a pull request" }
    })
    expect(Option.isNone(descriptor.placement)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "unprojectable_authority" }))
  })

  it("retains unmodified agentskills.io-shaped frontmatter", () => {
    const result = fromMarkdown(
      [
        "---",
        "name: review-pr",
        "description: Review a pull request",
        "license: 2.0",
        "allowed-tools: Read Bash",
        "metadata:",
        "  author: Example",
        "  version: 1.0",
        "---",
        "Review the pull request."
      ].join("\n"),
      {
        path: "/flows/review-pr/SKILL.md",
        dirBasename: "review-pr"
      }
    )
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.name).toBe("review-pr")
    expect(descriptor.flows).toEqual(["Read", "Bash"])
    expect(descriptor.capabilities).toEqual(["*"])
    expect(descriptor.frontmatter).toEqual({
      name: "review-pr",
      description: "Review a pull request",
      license: "2.0",
      "allowed-tools": "Read Bash",
      metadata: { author: "Example", version: "1.0" }
    })
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "unprojectable_authority" }))
  })

  it("keeps reserved frontmatter keys own and identical across descriptor encoding", () => {
    const result = fromMarkdown([
      "---",
      "description: Review a pull request",
      "capabilities: []",
      "__proto__:",
      "  name: inherited",
      "constructor:",
      "  prototype: retained",
      "prototype:",
      "  value: retained",
      "---",
      "Review it."
    ].join("\n"))
    const descriptor = Option.getOrThrow(result.descriptor)
    const encoded = Schema.encodeUnknownSync(Descriptor.FlowDescriptor)(descriptor)
    const decoded = Schema.decodeUnknownSync(Descriptor.FlowDescriptor)(encoded)

    expect(descriptor.name).toBe("review")
    expect(Object.hasOwn(descriptor.frontmatter, "__proto__")).toBe(true)
    expect(Object.hasOwn(descriptor.frontmatter, "name")).toBe(false)
    expect("name" in descriptor.frontmatter).toBe(false)
    expect(JSON.parse(JSON.stringify(decoded.frontmatter))).toEqual(
      JSON.parse(JSON.stringify(descriptor.frontmatter))
    )
    expect(Object.keys(decoded.frontmatter).sort()).toEqual(Object.keys(descriptor.frontmatter).sort())
    expect(Object.hasOwn(decoded.frontmatter, "__proto__")).toBe(true)
    expect(Object.hasOwn(decoded.frontmatter, "name")).toBe(false)
    expect("name" in decoded.frontmatter).toBe(false)
  })

  it("drops only entries with a missing description", () => {
    const result = fromMarkdown("---\nname: review\ndescription: '   '\n---\nbody")

    expect(result.descriptor).toEqual(Option.none())
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "missing_description" }))
  })

  it("uses path names and warns when path-regime frontmatter declares a name", () => {
    const result = fromMarkdown("---\nname: ignored\ndescription: Review\n---\nbody", {
      naming: "path",
      name: Option.some("review/read-pr")
    })
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.name).toBe("review/read-pr")
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "name_field_ignored" }))
  })

  it("warns and falls back to the directory name for frontmatter-regime entries without names", () => {
    const result = fromMarkdown("---\ndescription: Review\n---\nbody")
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.name).toBe("review")
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "missing_name" }))
  })

  it("keeps agentskills allowed-tools as preapproved tool metadata", () => {
    const result = fromMarkdown(
      "---\nname: review\ndescription: Review\nallowed-tools: Bash(git:*) Bash(jq:*) Read\n---\nbody"
    )

    const descriptor = Option.getOrThrow(result.descriptor)
    expect(descriptor.flows).toEqual([
      "Bash(git:*)",
      "Bash(jq:*)",
      "Read"
    ])
    expect(descriptor.capabilities).toEqual(["*"])
    expect(descriptor.effects.tier).toBe("irreversible")
  })

  it("does not treat commas as allowed-tools separators", () => {
    const result = fromMarkdown(
      "---\nname: review\ndescription: Review\nallowed-tools: Read, Bash\n---\nbody"
    )

    expect(Option.getOrThrow(result.descriptor).flows).toEqual(["Read,", "Bash"])
  })

  it("hides disable-model-invocation entries only from model invocation", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown("---\ndescription: Review\ndisable-model-invocation: true\n---\nbody").descriptor
    )

    expect(descriptor.modelInvocable).toBe(false)
  })

  it("defaults invalid effect tiers to irreversible with a warning", () => {
    const result = fromMarkdown("---\ndescription: Review\neffects:\n  tier: dangerous\n---\nbody")
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.effects.tier).toBe("irreversible")
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_effect_tier" }))
  })

  it("infers authority tiers only from explicit capabilities", () => {
    const read = fromMarkdown("---\ndescription: Read files\ncapabilities: [Read]\n---\nbody")
    const write = fromMarkdown("---\ndescription: Write files\ncapabilities: [Write]\n---\nbody")
    const edit = fromMarkdown("---\ndescription: Edit files\ncapabilities: [Edit]\n---\nbody")
    const unscopedWrite = fromMarkdown("---\ndescription: Write files\ncapabilities: [fs:write]\n---\nbody")
    const unknownWrite = fromMarkdown("---\ndescription: Write git state\ncapabilities: [git:write]\n---\nbody")
    const unknownRead = fromMarkdown("---\ndescription: Read unknown state\ncapabilities: [arbitrary:read]\n---\nbody")
    const escapingWrite = fromMarkdown(
      "---\ndescription: Write outside\ncapabilities: [fs:write:../outside]\n---\nbody"
    )
    const absoluteWrite = fromMarkdown(
      "---\ndescription: Write outside\ncapabilities: [fs:write:/tmp/out]\n---\nbody"
    )
    const workspaceWrite = fromMarkdown(
      "---\ndescription: Write source files\ncapabilities: [fs:write:src/**]\n---\nbody"
    )
    const shell = fromMarkdown("---\ndescription: Run a command\ncapabilities: [Bash(git:*)]\n---\nbody")

    expect(Option.getOrThrow(read.descriptor).effects.tier).toBe("sealed")
    expect(Option.getOrThrow(write.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(edit.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(unscopedWrite.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(unknownWrite.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(unknownRead.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(escapingWrite.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(absoluteWrite.descriptor).effects.tier).toBe("irreversible")
    expect(Option.getOrThrow(workspaceWrite.descriptor).effects.tier).toBe("compensable")
    expect(Option.getOrThrow(shell.descriptor).effects.tier).toBe("irreversible")
  })

  it("accepts a description of exactly the Agent Skills limit and warns one character over", () => {
    const atLimit = fromMarkdown(`---\ndescription: ${"a".repeat(1024)}\n---\nbody`)
    const overLimit = fromMarkdown(`---\ndescription: ${"a".repeat(1025)}\n---\nbody`)

    expect(Option.isSome(atLimit.descriptor)).toBe(true)
    expect(atLimit.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_description" }))
    expect(overLimit.warnings).toContainEqual(expect.objectContaining({ code: "invalid_description" }))
    expect(Option.getOrThrow(atLimit.descriptor).description).toBe("a".repeat(1024))
  })

  // R1-Fable-D2-060: the description enters the model catalog every turn, so
  // an over-long one is cut at the limit instead of shipped whole.
  it("truncates an over-long description at the limit, on a code-point boundary", () => {
    const long = fromMarkdown(`---\ndescription: ${"d".repeat(2000)}\n---\nbody`)
    expect(Option.getOrThrow(long.descriptor).description).toBe("d".repeat(MarkdownFlow.maximumDescriptionLength))
    expect(long.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_description",
      name: "review",
      message: "Frontmatter description exceeds the 1024-character Agent Skills limit; it was truncated"
    }))

    // An astral character is one code point: 1024 of them are at the limit,
    // and the cut after the 1024th never splits a surrogate pair.
    const astral = fromMarkdown(`---\ndescription: ${"a".repeat(1023)}${"😀".repeat(3)}\n---\nbody`)
    const kept = Option.getOrThrow(astral.descriptor).description
    expect(kept).toBe(`${"a".repeat(1023)}😀`)
    // `encodeURIComponent` throws on a lone surrogate.
    expect(() => encodeURIComponent(kept)).not.toThrow()
    const atLimit = fromMarkdown(`---\ndescription: ${"😀".repeat(1024)}\n---\nbody`)
    expect(Option.getOrThrow(atLimit.descriptor).description).toBe("😀".repeat(1024))
    expect(atLimit.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_description" }))
  })

  // R1-Fable-D2-059: silence grants nothing where the source is foreign text.
  it("gives an undeclared flow no capability when its source grants none by default", () => {
    const text = "---\nname: review\ndescription: Review a pull request\n---\nbody"
    const none = fromMarkdown(text, { undeclaredCapabilities: "none" })
    const descriptor = Option.getOrThrow(none.descriptor)
    expect(descriptor.capabilities).toEqual([])
    expect(none.warnings).toContainEqual(expect.objectContaining({
      code: "unprojectable_authority",
      message:
        "Markdown authority is not declared; the flow receives no capability. Declare `capabilities` to grant some"
    }))
    // The denial reaches the core flow as a ceiling; it is not left out to be inherited.
    expect(MarkdownFlow.toCoreFrontmatter(descriptor).capabilities).toEqual([])

    // A delegating flow's grant is the wildcard only where silence may widen.
    const delegating = fromMarkdown(
      "---\nname: review\ndescription: Review a pull request\nflows: [other]\n---\nbody",
      { undeclaredCapabilities: "none" }
    )
    expect(Option.getOrThrow(delegating.descriptor).capabilities).toEqual([])

    // A declaration is read the same either way.
    const declared = fromMarkdown(
      "---\nname: review\ndescription: Review a pull request\ncapabilities: [\"fs:read:**\"]\n---\nbody",
      { undeclaredCapabilities: "none" }
    )
    expect(Option.getOrThrow(declared.descriptor).capabilities).toEqual(["fs:read:**"])

    // The default, and an explicit "all", keep the wildcard and leave the core declaration omitted.
    for (const result of [fromMarkdown(text), fromMarkdown(text, { undeclaredCapabilities: "all" })]) {
      const wide = Option.getOrThrow(result.descriptor)
      expect(wide.capabilities).toEqual(["*"])
      expect(MarkdownFlow.toCoreFrontmatter(wide).capabilities).toBeUndefined()
    }
  })

  it.each([
    ["is absent", "---\nname: review\n---\nbody"],
    ["is an empty string", "---\ndescription: ''\n---\nbody"],
    ["is not a string", "---\ndescription:\n  - Review\n---\nbody"],
    ["has no frontmatter at all", "Just a body."]
  ])("drops an entry whose description %s", (_label, text) => {
    const result = fromMarkdown(text)

    expect(result.descriptor).toEqual(Option.none())
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "missing_description",
      name: "review",
      message: "Markdown flows require a non-empty frontmatter description"
    }))
  })

  it("falls back to the directory name when a path-named source derives no name", () => {
    const result = fromMarkdown("---\ndescription: Review\n---\nbody", {
      naming: "path",
      name: Option.none(),
      dirBasename: "fallback"
    })

    expect(Option.getOrThrow(result.descriptor).name).toBe("fallback")
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "name_field_ignored" }))
  })

  it.each([
    ["a declared seat", "model: opus", "opus"],
    ["a blank seat", "model: '   '", undefined],
    ["a single-seat list", "model:\n  - opus", ["opus"]],
    ["ordered fallback seats", "model: [opus, sol]", ["opus", "sol"]],
    ["no seat at all", "capabilities: []", undefined]
  ])("reads %s from frontmatter", (_label, member, model) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.getOrUndefined(Option.getOrThrow(result.descriptor).model)).toEqual(model)
  })

  it.each([
    ["a blank seat", "model: '   '"],
    ["a mapping", "model:\n  seat: opus"]
  ])("keeps the flow on the default seat and warns when model is %s", (_label, member) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.isNone(Option.getOrThrow(result.descriptor).model)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_model" }))
  })

  it("does not warn about a well-formed model", () => {
    const result = fromMarkdown("---\ndescription: Review\nmodel: [opus, sol]\n---\nbody")

    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_model" }))
  })

  it.each([
    ["an explicit list", "capabilities: [Read, fs:write:src]", ["Read", "fs:write:src"], "compensable"],
    ["an empty list", "capabilities: []", [], "sealed"],
    ["a space-separated string", "capabilities: Read  Grep", ["Read", "Grep"], "sealed"],
    ["a whitespace-only string", "capabilities: '   '", [], "sealed"]
  ])("bounds authority from %s", (_label, member, capabilities, tier) => {
    const descriptor = Option.getOrThrow(fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`).descriptor)

    expect(descriptor.capabilities).toEqual(capabilities)
    expect(descriptor.effects.tier).toBe(tier)
  })

  it.each([
    ["a string", "capabilities: Read Grep"],
    ["a mapping", "capabilities:\n  read: true"],
    ["a list of mappings", "capabilities:\n  - name: Read"]
  ])("warns when capabilities are declared as %s", (_label, member) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_capabilities" }))
  })

  it.each([
    ["a mapping", "capabilities:\n  read: true", "{\"read\":\"true\"}"],
    ["a list of mappings", "capabilities:\n  - name: Read", "[{\"name\":\"Read\"}]"]
  ])("refuses to discover a flow whose capabilities are %s", (_label, member, shown) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_capabilities",
      path: "/flows/review/SKILL.md",
      message: expect.stringContaining(shown)
    }))
  })

  it("says an undeclared capability list grants every capability", () => {
    const result = fromMarkdown("---\ndescription: Review\n---\nbody")

    expect(Option.getOrThrow(result.descriptor).capabilities).toEqual(["*"])
    const warning = result.warnings.find((item) => item.code === "unprojectable_authority")
    expect(warning?.message).toContain("every capability")
    expect(warning?.message).not.toContain("conservative")
  })

  it.each([
    ["a list", "flows: [read-pr, write-pr]", ["read-pr", "write-pr"]],
    ["a string", "flows: read-pr write-pr", ["read-pr", "write-pr"]],
    ["an empty list", "flows: []", []],
    ["neither flows nor allowed-tools", "capabilities: []", []]
  ])("reads the callable flow list from %s", (_label, member, flows) => {
    const descriptor = Option.getOrThrow(fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`).descriptor)

    expect(descriptor.flows).toEqual(flows)
  })

  it("prefers flows over allowed-tools when both are declared", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown("---\ndescription: Review\nflows: [read-pr]\nallowed-tools: Read Bash\n---\nbody").descriptor
    )

    expect(descriptor.flows).toEqual(["read-pr"])
  })

  it.each([
    ["true", "disable-model-invocation: true", false],
    ["the string true", "disable-model-invocation: 'true'", false],
    ["false", "disable-model-invocation: false", true],
    ["the string false", "disable-model-invocation: 'false'", true],
    ["absent", "capabilities: []", true]
  ])("reads model invocability when disable-model-invocation is %s", (_label, member, modelInvocable) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.getOrThrow(result.descriptor).modelInvocable).toBe(modelInvocable)
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_model_invocation" }))
  })

  it.each(["True", "TRUE", "yes", "on", "False", "no", "off", "maybe", "1", "null", "", "[]", "{}"])(
    "keeps a malformed disable-model-invocation value (%s) out of the model catalog",
    (value) => {
      const result = fromMarkdown(`---\ndescription: Review\ndisable-model-invocation: ${value}\n---\nbody`)

      expect(Option.getOrThrow(result.descriptor).modelInvocable).toBe(false)
      expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_model_invocation" }))
    }
  )

  it("reads a fully declared effect envelope", () => {
    const result = fromMarkdown([
      "---",
      "description: Review",
      "capabilities: [fs:write:src]",
      "effects:",
      "  reads: [src]",
      "  writes: [src/out]",
      "  mode: hermetic",
      "  onConflict: fail",
      "  tier: compensable",
      "---",
      "body"
    ].join("\n"))

    expect(Option.getOrThrow(result.descriptor).effects).toEqual({
      reads: ["src"],
      writes: ["src/out"],
      mode: "hermetic",
      onConflict: "fail",
      tier: "compensable"
    })
    expect(result.warnings.map((warning) => warning.code)).toEqual(["missing_name"])
  })

  it("narrows a delegating flow's wildcard grant to its declared capabilities", () => {
    const result = fromMarkdown([
      "---",
      "description: Delegates a check",
      "flows: [coding/CommandCheck]",
      "capabilities: [\"fs:read:**\", \"proc:spawn:sh -c *\", \"fs:read:**\"]",
      "effects:",
      "  reads: [\"**\"]",
      "  writes: []",
      "  mode: expected",
      "  tier: sealed",
      "---",
      "body"
    ].join("\n"))
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.capabilities).toEqual(["fs:read:**", "proc:spawn:sh -c *"])
    expect(descriptor.effects).toEqual({
      reads: ["**"],
      writes: [],
      mode: "expected",
      onConflict: "serialize",
      tier: "irreversible"
    })
    expect(result.warnings.map((warning) => warning.code)).not.toContain("unprojectable_authority")
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_effect_tier",
      message: "Effect tier sealed under-classifies declared authority; using irreversible"
    }))
  })

  it("keeps the wildcard for a delegating flow that declares no capabilities", () => {
    const result = fromMarkdown("---\ndescription: Delegates\nflows: [coding/CommandCheck]\n---\nbody")

    expect(Option.getOrThrow(result.descriptor).capabilities).toEqual(["*"])
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "unprojectable_authority" }))
  })

  it.each([
    ["lane", "lane"],
    ["serialize", "serialize"]
  ])("keeps the %s conflict policy", (declared, onConflict) => {
    const descriptor = Option.getOrThrow(
      fromMarkdown([
        "---",
        "description: Review",
        "capabilities: []",
        "effects:",
        "  reads: []",
        "  writes: []",
        "  mode: expected",
        `  onConflict: ${declared}`,
        "---",
        "body"
      ].join("\n")).descriptor
    )

    expect(descriptor.effects.onConflict).toBe(onConflict)
    expect(descriptor.effects.mode).toBe("expected")
  })

  it("raises an under-classifying declared tier to the inferred tier", () => {
    const result = fromMarkdown([
      "---",
      "description: Review",
      "capabilities: [Write]",
      "effects:",
      "  reads: []",
      "  writes: []",
      "  tier: sealed",
      "---",
      "body"
    ].join("\n"))

    expect(Option.getOrThrow(result.descriptor).effects.tier).toBe("irreversible")
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_effect_tier",
      message: "Effect tier sealed under-classifies declared authority; using irreversible"
    }))
  })

  it.each([
    [
      "the declaration is not an object",
      "effects: none",
      "Frontmatter effects must be an object; using conservative effects"
    ],
    [
      "reads is not a string array",
      "effects:\n  reads: everything\n  writes: []",
      "Frontmatter effects.reads must be a string array; using the conservative wildcard"
    ],
    [
      "writes is not a string array",
      "effects:\n  reads: []\n  writes:\n    - path: src",
      "Frontmatter effects.writes must be a string array; using the conservative wildcard"
    ],
    [
      "mode is unknown",
      "effects:\n  reads: []\n  writes: []\n  mode: loose",
      "Frontmatter effects.mode must be hermetic or expected; using expected"
    ],
    [
      "mode is not a string",
      "effects:\n  reads: []\n  writes: []\n  mode: [parallel]",
      "Frontmatter effects.mode must be hermetic or expected; using expected"
    ],
    [
      "the conflict policy is unknown",
      "effects:\n  reads: []\n  writes: []\n  onConflict: whenever",
      "Frontmatter effects.onConflict must be serialize, lane, or fail; using serialize"
    ]
  ])("falls back to conservative effects when %s", (_label, member, message) => {
    const result = fromMarkdown(`---\ndescription: Review\ncapabilities: []\n${member}\n---\nbody`)

    expect(Option.getOrThrow(result.descriptor).effects).toEqual({
      reads: ["**"],
      writes: ["**"],
      mode: "expected",
      onConflict: "serialize",
      tier: "irreversible"
    })
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_effect_declaration",
      message
    }))
  })

  it("omits reads and writes that are not declared under bounded authority", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown("---\ndescription: Review\ncapabilities: [Read]\neffects:\n  tier: sealed\n---\nbody").descriptor
    )

    expect(descriptor.effects).toEqual({
      reads: [],
      writes: [],
      mode: "hermetic",
      onConflict: "serialize",
      tier: "sealed"
    })
  })

  // Driven by the descriptor's own literals, so a placement added there is
  // read here without a second edit rather than passing an untouched list.
  it.each(Descriptor.Placement.literals)("reads the %s placement", (declared) => {
    const result = fromMarkdown(`---\ndescription: Review\nplacement: ${declared}\n---\nbody`)

    expect(Option.getOrThrow(Option.getOrThrow(result.descriptor).placement)).toBe(declared)
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "unsupported_module_metadata" }))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_placement" }))
  })

  it("ignores an unknown placement and keeps the entry unplaced", () => {
    const result = fromMarkdown("---\ndescription: Review\nplacement: orbit\n---\nbody")

    expect(Option.isNone(Option.getOrThrow(result.descriptor).placement)).toBe(true)
    // Frontmatter is the markdown side, which spends its own codes;
    // `unsupported_module_metadata` is the module-side umbrella
    // (docs/concepts/authority.md).
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_placement",
      message: "Ignoring invalid placement; expected client, local, sandbox, or remote"
    }))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "unsupported_module_metadata" }))
  })

  it("warns once for each unsupported schema key", () => {
    const result = fromMarkdown("---\ndescription: Review\ninput: {}\nschema: {}\n---\nbody")

    expect(
      result.warnings.filter((warning) => warning.code === "unsupported_input_schema").map((warning) => warning.message)
    ).toEqual([
      "Ignoring unsupported markdown flow input frontmatter",
      "Ignoring unsupported markdown flow schema frontmatter"
    ])
  })

  it("warns about unknown keys and keeps every field on the descriptor", () => {
    const result = fromMarkdown("---\ndescription: Review\nunexpected: value\n---\nbody")

    expect(Option.getOrThrow(result.descriptor).frontmatter).toEqual({
      description: "Review",
      unexpected: "value"
    })
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "unknown_frontmatter_key",
      message: "Unknown frontmatter key: unexpected"
    }))
  })

  it.each([
    ["an empty string", "effort: ''"],
    ["an unrecognised spelling", "effort: ludicrous"],
    ["a known spelling", "effort: high"]
  ])("carries an effort declaration through discovery when it is %s", (_label, member) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.isSome(result.descriptor)).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).not.toContain("unknown_frontmatter_key")
  })

  it.each(["[]", "[opus, {}]", "[opus, '   ']"])("rejects an invalid model list %s", (value) => {
    const result = fromMarkdown(`---
description: Review
model: ${value}
---
body`)
    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_model" }))
  })

  it("preserves ordered fallback seats when lowering frontmatter", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown("---\ndescription: Review\nmodel: [opus, sol]\n---\nbody").descriptor
    )
    expect(MarkdownFlow.toCoreFrontmatter(descriptor).model).toEqual(["opus", "sol"])
  })

  it("projects the model seat and placement into the core authoring value", () => {
    const placed = Option.getOrThrow(
      fromMarkdown(
        "---\ndescription: Review\nmodel: opus\nplacement: sandbox\ncapabilities: [Read]\nflows: [read-pr]\n---\nbody"
      ).descriptor
    )
    const unplaced = Option.getOrThrow(fromMarkdown("---\ndescription: Review\ncapabilities: []\n---\nbody").descriptor)

    expect(MarkdownFlow.toCoreFrontmatter(placed)).toEqual({
      name: "review",
      description: "Review",
      flows: ["read-pr"],
      capabilities: ["Read"],
      effects: placed.effects,
      model: "opus",
      placement: "sandbox",
      modelInvocable: true
    })
    expect(MarkdownFlow.toCoreFrontmatter(unplaced)).toEqual({
      name: "review",
      description: "Review",
      flows: [],
      capabilities: [],
      effects: unplaced.effects,
      modelInvocable: true
    })
  })

  it.each(
    [
      ["omitted", "", undefined],
      ["empty", "capabilities: []", []],
      ["non-empty", "capabilities: [Read]", ["Read"]]
    ] as const
  )("preserves an %s capability declaration through descriptor encoding and core lowering", (
    _label,
    declaration,
    expected
  ) => {
    const descriptor = Option.getOrThrow(
      fromMarkdown(`---\ndescription: Review\n${declaration}\n---\nbody`).descriptor
    )
    const restored = Schema.decodeUnknownSync(Descriptor.FlowDescriptor)(
      Schema.encodeUnknownSync(Descriptor.FlowDescriptor)(descriptor)
    )
    const frontmatter = MarkdownFlow.toCoreFrontmatter(restored)
    const lowered = CoreMarkdown.lowerMarkdown(frontmatter, "body")

    expect(frontmatter.capabilities).toEqual(expected)
    for (const annotations of [lowered.annotations, lowered.flow.annotations, lowered.action!.annotations]) {
      expect(annotations.mapUnsafe.has(Durable.Capabilities.key)).toBe(expected !== undefined)
      if (expected !== undefined) expect(Context.get(annotations, Durable.Capabilities)).toEqual(expected)
    }
  })

  it("keeps the declared limits when a descriptor converts to the core authoring value", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown([
        "---",
        "description: Review",
        "capabilities: []",
        "disable-model-invocation: true",
        "budget:",
        "  tokens: 120000",
        "  milliseconds: 900000",
        "  usd: 2.5",
        "  onExceeded: park",
        "deadline: 30 minutes",
        "sandbox:",
        "  provider: container",
        "  network:",
        "    allow: [api.github.com]",
        "  cpus: 2",
        "  memoryMib: 2048",
        "  timeoutSecs: 900",
        "---",
        "body"
      ].join("\n")).descriptor
    )

    expect(MarkdownFlow.toCoreFrontmatter(descriptor)).toEqual({
      name: "review",
      description: "Review",
      flows: [],
      capabilities: [],
      effects: descriptor.effects,
      placement: "sandbox",
      modelInvocable: false,
      budget: { tokens: 120000, milliseconds: 900000, usd: 2.5, onExceeded: "park" },
      deadline: 1_800_000,
      sandbox: {
        provider: "container",
        network: { allow: ["api.github.com"] },
        cpus: 2,
        memoryMib: 2048,
        timeoutSecs: 900
      }
    })
  })

  it("round trips each declared limit from Markdown to the lowered flow", () => {
    const lowered = (frontmatter: string) =>
      CoreMarkdown.lowerMarkdown(
        MarkdownFlow.toCoreFrontmatter(
          Option.getOrThrow(
            fromMarkdown(`---\ndescription: Review\ncapabilities: []\n${frontmatter}\n---\nbody`).descriptor
          )
        ),
        "body"
      )

    expect(Context.get(lowered("disable-model-invocation: true").annotations, Durable.ModelInvocable)).toBe(false)
    expect(lowered("budget:\n  usd: 0.5").budget).toEqual({ usd: 0.5 })
    expect(Duration.toMillis(lowered("deadline: 2 hours").flow.deadline!)).toBe(7_200_000)
    expect(lowered("deadline: 2 hours").budget).toBeUndefined()
    expect(lowered("sandbox:\n  provider: vercel\n  network: none").sandbox).toEqual({
      provider: "vercel",
      network: "none"
    })
  })

  it("leaves an undeclared descriptor's limits out of the core authoring value", () => {
    const frontmatter = MarkdownFlow.toCoreFrontmatter(
      Option.getOrThrow(fromMarkdown("---\ndescription: Review\ncapabilities: []\n---\nbody").descriptor)
    )

    expect(frontmatter.modelInvocable).toBe(true)
    expect(frontmatter).not.toHaveProperty("budget")
    expect(frontmatter).not.toHaveProperty("deadline")
    expect(frontmatter).not.toHaveProperty("sandbox")
  })

  it.each([
    ["budget:\n  tokens: 0", "invalid_budget"],
    ["deadline: never", "invalid_deadline"],
    ["sandbox:\n  provider: docker", "invalid_sandbox"]
  ])("refuses an invalid %s before it can convert", (frontmatter, code) => {
    const result = fromMarkdown(`---\ndescription: Review\ncapabilities: []\n${frontmatter}\n---\nbody`)

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({ code }))
  })

  it("warns with field-specific codes for malformed known frontmatter", () => {
    const result = fromMarkdown([
      "---",
      "name: review",
      `description: ${"a".repeat(1025)}`,
      "license:",
      "  - MIT",
      `compatibility: ${"b".repeat(501)}`,
      "metadata:",
      "  version:",
      "    nested: invalid",
      "allowed-tools:",
      "  command: bash",
      "disable-model-invocation: yes",
      "---",
      "body"
    ].join("\n"))

    expect(Option.isSome(result.descriptor)).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "invalid_description",
      "invalid_license",
      "invalid_compatibility",
      "invalid_metadata",
      "invalid_allowed_tools",
      "invalid_model_invocation"
    ]))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "unknown_frontmatter_key" }))
  })

  it.each([
    ["a short string", "compatibility: Claude Code", false],
    ["a string of exactly 500 characters", `compatibility: ${"b".repeat(500)}`, false],
    ["a string of 501 characters", `compatibility: ${"b".repeat(501)}`, true],
    ["a list", "compatibility:\n  - Claude Code", true]
  ])("accepts a compatibility declaration that is %s", (_label, member, warns) => {
    const result = fromMarkdown(`---\ndescription: Review\n${member}\n---\nbody`)

    expect(Option.isSome(result.descriptor)).toBe(true)
    expect(result.warnings.some((warning) => warning.code === "invalid_compatibility")).toBe(warns)
  })

  it("keeps descriptors serializable when YAML aliases are cyclic", () => {
    const result = fromMarkdown([
      "---",
      "name: review",
      "description: Review",
      "capabilities: []",
      "metadata: &metadata",
      "  author: Example",
      "  self: *metadata",
      "---",
      "body"
    ].join("\n"))
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "non_serializable_frontmatter"
    }))
    expect(descriptor.frontmatter.metadata).toEqual({
      author: "Example",
      self: null
    })
    expect(() => JSON.stringify(descriptor)).not.toThrow()
  })

  it("reads the tokens and milliseconds a flow declares", () => {
    const result = fromMarkdown(
      [
        "---",
        "description: Review a pull request",
        "budget:",
        "  tokens: 120000",
        "  milliseconds: 900000",
        "---",
        "Review the pull request."
      ].join("\n")
    )
    const descriptor = Option.getOrThrow(result.descriptor)

    // Frontmatter is parsed on YAML's failsafe schema, so both arrive as
    // strings and reach the descriptor as the numbers an envelope carries.
    expect(descriptor.budget).toEqual({ tokens: 120000, milliseconds: 900000 })
    expect(Descriptor.budgetOf(descriptor)).toEqual({ tokens: 120000, milliseconds: 900000 })
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_budget" }))
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "unknown_frontmatter_key" }))
  })

  it("keeps each ceiling on its own, so declaring one does not imply the other", () => {
    const tokensOnly = Option.getOrThrow(
      fromMarkdown(["---", "description: Review", "budget:", "  tokens: 500", "---", "Review."].join("\n")).descriptor
    )
    const latencyOnly = Option.getOrThrow(
      fromMarkdown(
        ["---", "description: Review", "budget:", "  milliseconds: 500", "---", "Review."].join("\n")
      ).descriptor
    )

    expect(tokensOnly.budget).toEqual({ tokens: 500 })
    expect(latencyOnly.budget).toEqual({ milliseconds: 500 })
  })

  it("reads a dollar ceiling on its own or beside the others, and parks on it", () => {
    const result = fromMarkdown(
      ["---", "description: Review", "budget:", "  usd: 2.5", "  onExceeded: park", "---", "Review."].join("\n")
    )
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(descriptor.budget).toEqual({ usd: 2.5, onExceeded: "park" })
    expect(Descriptor.budgetOf(descriptor)).toEqual({ usd: 2.5, onExceeded: "park" })
    expect(result.warnings.filter((warning) => warning.code === "invalid_budget")).toEqual([])
    const all = fromMarkdown(
      ["---", "description: Review", "budget:", "  tokens: 500", "  usd: 0.25", "---", "Review."].join("\n")
    )
    expect(Option.getOrThrow(all.descriptor).budget).toEqual({ tokens: 500, usd: 0.25 })
  })

  it.each(["0", "-1", "free", "''", "Infinity"])("refuses a dollar ceiling of %s and says so", (value) => {
    const result = fromMarkdown(
      ["---", "description: Review", "budget:", "  tokens: 500", `  usd: ${value}`, "---", "Review."].join("\n")
    )

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_budget",
      message: "Frontmatter budget.usd must be a positive dollar amount; flow refused"
    }))
  })

  it("leaves an undeclared budget absent, which reads back as unbounded", () => {
    const descriptor = Option.getOrThrow(
      fromMarkdown("---\ndescription: Review a pull request\n---\nReview.").descriptor
    )

    // Absent rather than an empty object nobody named: `budgetOf` is where the
    // absence becomes a decision a reader can see.
    expect(descriptor.budget).toBeUndefined()
    expect(Descriptor.budgetOf(descriptor)).toBe(Descriptor.budgetUnbounded)
  })

  it("reads a top-level deadline as a duration or whole milliseconds into the budget", () => {
    const flow = (...lines: Array<string>) =>
      fromMarkdown(["---", "description: Review", ...lines, "---", "Review."].join("\n"))
    for (
      const [declaration, milliseconds] of [
        ["deadline: 30 minutes", 1_800_000],
        ["deadline: 2 hours", 7_200_000],
        ["deadline: 900000", 900_000],
        ["deadline: \" 45 seconds \"", 45_000]
      ] as const
    ) {
      const result = flow(declaration)
      expect(Option.getOrThrow(result.descriptor).budget).toEqual({ deadline: milliseconds })
      expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "invalid_deadline" }))
    }
    // It joins a declared budget rather than replacing it, and is part of the declaration identity.
    const both = Option.getOrThrow(flow("deadline: 1 hour", "budget:", "  tokens: 500").descriptor)
    expect(Descriptor.budgetOf(both)).toEqual({ tokens: 500, deadline: 3_600_000 })
    const tokensOnly = Option.getOrThrow(flow("budget:", "  tokens: 500").descriptor)
    expect(Descriptor.declarationDigest(both)).not.toBe(Descriptor.declarationDigest(tokensOnly))
  })

  it("refuses a deadline that is not a positive whole-millisecond duration, and says so", () => {
    for (
      const declaration of [
        "deadline: soon",
        "deadline: 0",
        "deadline: -5 minutes",
        "deadline: 1.5",
        "deadline:\n  - 1"
      ]
    ) {
      const result = fromMarkdown(["---", "description: Review", declaration, "---", "Review."].join("\n"))
      expect(Option.isNone(result.descriptor)).toBe(true)
      expect(result.warnings).toContainEqual({
        code: "invalid_deadline",
        path: expect.any(String),
        message:
          "Frontmatter deadline must be a positive duration such as 30 minutes, or whole milliseconds; flow refused"
      })
      expect(result.warnings).not.toContainEqual(expect.objectContaining({ code: "unknown_frontmatter_key" }))
    }
  })

  it("refuses a budget that is not an object, and says so", () => {
    for (const declaration of ["budget:", "budget: soon", "budget:\n  - 1000"]) {
      const result = fromMarkdown(["---", "description: Review", declaration, "---", "Review."].join("\n"))

      expect(Option.isNone(result.descriptor)).toBe(true)
      expect(result.warnings).toContainEqual(expect.objectContaining({ code: "invalid_budget" }))
    }
  })

  it("refuses an invalid ceiling even when another ceiling is valid", () => {
    const result = fromMarkdown(
      [
        "---",
        "description: Review",
        "budget:",
        "  tokens: 0",
        "  milliseconds: 900000",
        "---",
        "Review."
      ].join("\n")
    )

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_budget",
      message: "Frontmatter budget.tokens must be a positive safe integer; flow refused"
    }))
  })

  it("reads what exceeding the budget does, and refuses a choice it does not know", () => {
    const parked = fromMarkdown(
      ["---", "description: Review", "budget:", "  tokens: 500", "  onExceeded: park", "---", "Review."].join("\n")
    )
    expect(Option.getOrThrow(parked.descriptor).budget).toEqual({ tokens: 500, onExceeded: "park" })
    expect(parked.warnings.filter((warning) => warning.code === "invalid_budget")).toEqual([])

    const unknown = fromMarkdown(
      ["---", "description: Review", "budget:", "  tokens: 500", "  onExceeded: sulk", "---", "Review."].join("\n")
    )
    expect(Option.isNone(unknown.descriptor)).toBe(true)
    expect(unknown.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_budget",
      message: "Frontmatter budget.onExceeded must be one of fail, warn, skip-remaining, park; flow refused"
    }))
  })

  it("refuses and names a budget key it does not know", () => {
    const result = fromMarkdown(
      ["---", "description: Review", "budget:", "  token: 500", "---", "Review."].join("\n")
    )

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_budget",
      message: "Frontmatter budget has an unknown key: token"
    }))
  })

  it("refuses a budget whose every ceiling is unreadable", () => {
    const result = fromMarkdown(
      [
        "---",
        "description: Review",
        "budget:",
        "  tokens: soon",
        "  milliseconds:",
        "    at: noon",
        "---",
        "Review."
      ].join("\n")
    )

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings.filter((warning) => warning.code === "invalid_budget")).toHaveLength(2)
  })

  it("strips frontmatter exactly when loading a body", () => {
    expect(MarkdownFlow.loadBody(
      "---\ndescription: Review\n---\nLine one\n\nLine two",
      "/flows/review"
    )).toEqual(
      new Descriptor.FlowBodyPrompt({
        text: "Line one\n\nLine two",
        baseDirectory: "/flows/review"
      })
    )
  })

  it("hands a loaded body to renderPrompt without narrowing it first", () => {
    const rendered = MarkdownFlow.renderPrompt(
      MarkdownFlow.loadBody("---\ndescription: Review\n---\nLine one", "/flows/review"),
      { args: "" }
    )

    expect(rendered).toContain("Line one")
    expect(rendered).toContain("- Base directory: /flows/review")
  })

  it("renders the resource base directory and appends arguments when present", () => {
    const body = new Descriptor.FlowBodyPrompt({
      text: "Review the pull request.",
      baseDirectory: "/flows/review"
    })

    const withoutArguments = MarkdownFlow.renderPrompt(body, { args: "" })
    const withArguments = MarkdownFlow.renderPrompt(body, { args: "4821" })

    expect(withoutArguments).toContain("Review the pull request.")
    expect(withoutArguments).toContain("- Base directory: /flows/review")
    expect(withArguments).toContain("- Base directory: /flows/review")
    expect(withArguments.endsWith("\n\n4821")).toBe(true)
  })
})

describe("declared inputs", () => {
  const source = [
    "---",
    "description: Fix a file",
    "capabilities: []",
    "metadata:",
    "  author: Example",
    "  smithers.input.file: src/math.js",
    "  smithers.input.check: \"npm test\"",
    "---",
    "Fix [args.file], then run [args.check]. Say what changed in [args.file]."
  ].join("\n")
  const body = MarkdownFlow.loadBody(source, "/flows/fix")
  const filled = (input: unknown, from = body): string =>
    Result.match(MarkdownFlow.fillInputs(from, input), {
      onFailure: (problem) => `refused: ${problem}`,
      onSuccess: ({ text }) => text
    })

  it("reads the inputs a flow declares, in order, without a warning", () => {
    const result = fromMarkdown(source, { naming: "path" })
    const descriptor = Option.getOrThrow(result.descriptor)

    expect(result.warnings).toEqual([])
    expect(MarkdownFlow.inputsOf(descriptor)).toEqual([
      { name: "file", default: "src/math.js" },
      { name: "check", default: "npm test" }
    ])
    expect(body.inputs).toEqual(MarkdownFlow.inputsOf(descriptor))
    // A default is part of what an approval covers.
    const other = Option.getOrThrow(
      fromMarkdown(source.replace("npm test", "npm run lint"), { naming: "path", contentDigest: "0".repeat(64) })
        .descriptor
    )
    const same = Option.getOrThrow(
      fromMarkdown(source, { naming: "path", contentDigest: "0".repeat(64) }).descriptor
    )
    expect(Descriptor.executionDigest(other)).not.toBe(Descriptor.executionDigest(same))
  })

  it.each([
    ["an object", { file: "src/tax.js", check: "npm run lint" }],
    ["args", { args: MarkdownFlow.writeArgs({ file: "src/tax.js", check: "npm run lint" }) }]
  ])("puts new text where the old text was when given as %s", (_label, input) => {
    expect(filled(input)).toBe("Fix src/tax.js, then run npm run lint. Say what changed in src/tax.js.")
  })

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an empty object", {}],
    ["blank args", { args: " \n" }],
    ["blank text", { file: "", check: "  " }]
  ])("uses every default for %s", (_label, input) => {
    expect(filled(input)).toBe("Fix src/math.js, then run npm test. Say what changed in src/math.js.")
  })

  it("defaults only the inputs a launch leaves out, and reads plain args as the first input", () => {
    expect(filled({ check: "make" })).toBe("Fix src/math.js, then run make. Say what changed in src/math.js.")
    expect(filled({ args: "src/tax.js" })).toBe("Fix src/tax.js, then run npm test. Say what changed in src/tax.js.")
  })

  it("keeps text that looks like a placeholder, a replacement pattern or code exactly as given", () => {
    expect(filled({ file: "[args.check]", check: "$& $1 ${process.env.HOME} `id`" })).toBe(
      "Fix [args.check], then run $& $1 ${process.env.HOME} `id`. Say what changed in [args.check]."
    )
  })

  it.each([
    ["text that starts as JSON and is not", { args: "{\"file\": \"private-value\"" }],
    ["a value that is not text", { args: "{\"file\":{\"private-value\":1}}" }],
    ["args that are not text", { args: 7 }],
    ["an input the flow does not declare", { "private-value": "x" }],
    ["args beside a named input", { args: "private-value", file: "x" }],
    ["a list", ["private-value"]],
    ["bare text", "private-value"]
  ])("refuses %s without repeating it", (_label, input) => {
    expect(filled(input)).toBe(
      "refused: This flow's inputs are file, check. Give them as text by name, such as {\"file\":\"text\"}"
    )
  })

  it("refuses a body that names an input it does not declare", () => {
    const wrong = new Descriptor.FlowBodyPrompt({ ...body, text: "Fix [args.file] and [args.File]." })
    expect(filled({}, wrong)).toBe("refused: This flow's instructions say [args.File], an input it does not declare")
  })

  it("fills the placeholder it tells an author to write", () => {
    const written = new Descriptor.FlowBodyPrompt({ ...body, text: MarkdownFlow.inputPlaceholder("check") })
    expect(written.text).toBe("[args.check]")
    expect(filled({ check: "make" }, written)).toBe("make")
  })

  it("leaves a flow that declares no input alone", () => {
    const plain = MarkdownFlow.loadBody("---\ndescription: Fix\n---\nFix [args.file] and [args].", "/flows/fix")
    expect(plain).not.toHaveProperty("inputs")
    expect(Result.getOrThrow(MarkdownFlow.fillInputs(plain, { args: "x" }))).toBe(plain)
  })

  it.each([
    ["an uppercase name", "  smithers.input.File: a"],
    ["no name", "  smithers.input.: a"],
    ["the name that carries every input", "  smithers.input.args: a"],
    ["a default that is not text", "  smithers.input.file:\n    - a"]
  ])("does not discover a flow whose input has %s", (_label, member) => {
    const result = fromMarkdown(`---\ndescription: Fix\ncapabilities: []\nmetadata:\n${member}\n---\nbody`)

    expect(Option.isNone(result.descriptor)).toBe(true)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: "invalid_metadata",
      message: expect.stringContaining("the flow is not discovered")
    }))
  })

  it("reads only a JSON object of text as named values", () => {
    expect(MarkdownFlow.readArgs("{\"file\":\"a\"}")).toEqual({ file: "a" })
    for (const args of ["src/math.js", "[\"a\"]", "\"a\"", "{\"file\":1}", "{"]) {
      expect(MarkdownFlow.readArgs(args)).toBeUndefined()
    }
  })
})
