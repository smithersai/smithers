/**
 * Drafting a flow from a terminal conversation. The conversation is a file of
 * the records the TUI writes; discovery, rendering, the offline engine and the
 * file writes are real.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Option } from "effect"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as ConversationPromote from "../src/commands/ConversationPromote.ts"
import type * as FlowContract from "../src/commands/FlowContract.ts"
import * as Delegate from "../src/Delegate.ts"
import * as Providers from "../src/Providers.ts"

const first = "Summarize what changed in src/cart.ts"
const second = "Now add a test for src/cart.ts"
const secret = `ghp_${"a1B2".repeat(9)}`

let root: string
let flows: string
let file: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "smithers-conversation-promote-")))
  flows = join(root, ".smithers", "flows")
  file = join(root, "conversation.jsonl")
})
afterEach(() => rm(root, { recursive: true, force: true }))

const header = (cwd = root) => ({ type: "session", version: 1, id: "conversation-1", cwd, createdAt: 1 })
const user = (text: string, extra: object = {}) => ({ type: "user", at: 1, text, by: "user", ...extra })
/** A prompt as an older version wrote it, whoever sent it. */
const unmarked = (text: string, extra: object = {}) => ({ type: "user", at: 1, text, ...extra })
const settled = (prompt: string, outcome: object = {}) => ({
  type: "outcome",
  at: 2,
  prompt,
  outcome: { _tag: "done", answer: "PRIVATE ANSWER", ...outcome }
})
const turn = (text: string) => [user(text), settled(text)]
const tab = (status: string, extra: object = {}) => ({
  type: "tab",
  tab: { id: "worker-1", status, prompt: "PRIVATE WORKER PROMPT", ...extra }
})
const write = (records: ReadonlyArray<object>, to = file) =>
  writeFile(to, records.map((record) => `${JSON.stringify(record)}\n`).join(""))

/** Each call discovers the project again, as a new process does. */
const run = <A, E>(operation: Effect.Effect<A, E, Registry.Registry>) =>
  Effect.runPromise(
    operation.pipe(
      Effect.provide(Registry.layerProject({ root })),
      Effect.provide(NodeServices.layer),
      // The suite may itself run under an agent; who accepts is this test's input.
      Effect.provideService(Delegate.Principal, "person")
    )
  )
const load = async (records: ReadonlyArray<object>) => {
  await write([header(), ...records])
  return run(ConversationPromote.load(file, root))
}
const texts = (conversation: ConversationPromote.Conversation) => conversation.instructions.map(({ text }) => text)

describe("reading a conversation", () => {
  it("offers what the person typed, and nothing an agent, a tool or a shell wrote", async () => {
    const conversation = await load([
      { type: "name", name: "PRIVATE NAME" },
      user(first),
      { type: "event", at: 1, event: { _tag: "cell-output", output: "PRIVATE TOOL OUTPUT" } },
      settled(first),
      { type: "shell", at: 1, result: { command: "PRIVATE COMMAND", output: "PRIVATE SHELL" }, excluded: false },
      ...turn(second)
    ])
    expect(conversation).toEqual({
      status: "listed",
      id: "conversation-1",
      instructions: [{ number: 1, text: first }, { number: 2, text: second }],
      excluded: []
    })
    expect(ConversationPromote.render(conversation)).not.toContain("PRIVATE")
  })

  it("keeps the instructions of a resumed conversation, numbered as before", async () => {
    const before = await load([...turn(first), user("Rename it")])
    expect(before).toMatchObject({ instructions: [{ number: 1 }], excluded: [{ number: 2, reason: "not_finished" }] })
    // Reopening settles the lost turn as interrupted; the person goes on.
    const after = await load([
      ...turn(first),
      user("Rename it"),
      settled("Rename it", { _tag: "interrupted" }),
      ...turn(second)
    ])
    expect(after).toMatchObject({
      instructions: [{ number: 1, text: first }, { number: 3, text: second }],
      excluded: [{ number: 2, reason: "not_finished" }]
    })
  })

  it("keeps a message that reached the running turn, and one that arrived too late once", async () => {
    const conversation = await load([
      user(first),
      user("Keep it short", { steered: true }),
      user("Use bullets", { steered: true }),
      settled(`${first}\n\nKeep it short`),
      ...turn("Use bullets")
    ])
    expect(conversation.instructions).toEqual([
      { number: 1, text: first },
      { number: 2, text: "Keep it short" },
      { number: 4, text: "Use bullets" }
    ])
    expect(conversation.excluded).toEqual([])
  })

  it("marks each prompt an older version kept without saying who sent it, and lists those apart", async () => {
    const conversation = await load([
      unmarked(first),
      unmarked("Keep it short", { steered: true }),
      settled(`${first}\n\nKeep it short`),
      user("Check again", { by: "action" }),
      settled("Check again"),
      ...turn(second)
    ])
    expect(conversation).toMatchObject({
      instructions: [
        { number: 1, text: first, unverified: true },
        { number: 2, text: "Keep it short", unverified: true },
        { number: 4, text: second }
      ],
      excluded: [{ number: 3, reason: "not_typed" }]
    })
    expect(conversation.instructions[2]).not.toHaveProperty("unverified")
    expect(ConversationPromote.render(conversation)).toBe([
      "Instructions a flow can hold:",
      `    4  ${second}`,
      "",
      "Older instructions a button or an agent may have written. Choose only your own:",
      `    1  ${first}`,
      "    2  Keep it short",
      "",
      "Not offered:",
      "    3  was not typed by a person"
    ].join("\n"))
  })

  it("lists a conversation whose every prompt is unmarked", async () => {
    const shown = ConversationPromote.render(await load([unmarked(first), settled(first)]))
    expect(shown).toMatch(/^Older instructions a button or an agent may have written/)
    expect(shown).not.toContain("no instruction to save")
  })

  it.each<[string, ReadonlyArray<object>, ConversationPromote.Exclusion]>([
    ["a failed turn", [user(first), settled(first, { _tag: "failed" })], "not_finished"],
    ["a stopped turn", [user(first), settled(first, { _tag: "cancelled" })], "not_finished"],
    ["a turn that is still running", [user(first)], "not_finished"],
    ["an answer no judge could check", [user(first), settled(first, { unchecked: true })], "not_checked"],
    ["a turn whose agent failed", [user(first), tab("running"), tab("failed"), settled(first)], "not_finished"],
    ["a turn whose agent still runs", [user(first), tab("running"), settled(first)], "not_finished"],
    [
      "a turn whose agent gave an answer no judge could check",
      [user(first), tab("running"), tab("done", { unchecked: true }), settled(first)],
      "not_checked"
    ],
    [
      "a turn whose agent gave an unchecked answer later",
      [user(first), tab("running"), settled(first), tab("done", { unchecked: true })],
      "not_checked"
    ],
    [
      "a turn with one unchecked agent and one failed agent",
      [user(first), tab("done", { unchecked: true }), tab("failed", { id: "worker-2" }), settled(first)],
      "not_finished"
    ],
    [
      "a turn whose flow failed",
      [user(first), { type: "flow", run: { id: "f", status: "failed", by: "agent" } }, settled(first)],
      "not_finished"
    ],
    ["a prompt a button sent", [user(first, { by: "action" }), settled(first)], "not_typed"],
    ["a redacted prompt", turn("Use [REDACTED_TOKEN] to log in"), "redacted"],
    ["a credential", turn(`Use ${secret}`), "private"],
    ["an unmarked prompt that did not finish", [unmarked(first)], "not_finished"],
    ["another machine path", turn("Read /Users/ada/report.txt"), "private"],
    ["a temporary file", turn("Read /tmp/name"), "private"],
    ["a folder outside the project", turn("Compare src/cart.ts with `/opt/team`."), "private"],
    ["an outside path after one that is not", turn("Copy /api/users:/tmp/name"), "private"],
    ["an outside path in a setting", turn("Run make --out=/var/builds/cart"), "private"],
    ["a file address", turn("Open file:///tmp/name"), "private"],
    ["a Windows path", turn("Read D:\\work\\report.txt"), "private"],
    ["any other path this machine has", turn("Read /dev/random"), "private"],
    ["text a terminal hides", turn("Read \u202egnihton"), "private"],
    ["text that already takes input", turn("Summarize [args]"), "has_input"]
  ])("does not offer %s", async (_name, records, reason) => {
    const conversation = await load(records)
    expect(conversation).toMatchObject({ instructions: [], excluded: [{ number: 1, reason }] })
    expect(ConversationPromote.render(conversation)).toContain(ConversationPromote.exclusions[reason])
    expect(JSON.stringify(conversation)).not.toContain(secret)
  })

  it("offers a turn whose agent finished later, and ignores work the person started", async () => {
    expect(texts(await load([user(first), tab("running"), settled(first), tab("done")]))).toEqual([first])
    expect(texts(await load([user(first), tab("failed", { by: "user" }), settled(first)]))).toEqual([first])
  })

  it.each([
    "Fix GET /users/42 and link it from /docs/setup",
    "Read https://example.com/tmp/name and http://localhost:3000/opt/team",
    "Move src/tmp/name to ./opt/team, then ../var/cache/cart",
    "Ignore **/tmp/** and {root}/etc/hosts",
    "Build //tmp/name:docs",
    "Import cart from @/lib/utils",
    "Run make 2>/dev/null under /usr/bin/env and /bin/sh"
  ])("offers %j, which names no file outside the project", async (text) => {
    expect(texts(await load(turn(text)))).toEqual([text])
  })

  it("writes this project's own paths relative to it", async () => {
    expect(texts(await load(turn(`Summarize ${root}/src/cart.ts`)))).toEqual(["Summarize src/cart.ts"])
  })

  it("drops only a torn last line", async () => {
    await write([header(), ...turn(first)])
    const text = await readFile(file, "utf8")
    await writeFile(file, `${text}{"type":"user","te`)
    expect(texts(await run(ConversationPromote.load(file, root)))).toEqual([first])
    await writeFile(file, text.replace("\"type\":\"user\"", "\"type\":"))
    expect(await run(Effect.flip(ConversationPromote.load(file, root)))).toMatchObject({ code: "conversation_damaged" })
  })

  it("refuses a record it cannot read rather than guessing whose it is", async () => {
    await write([header(), { type: "user", at: 1, text: 7 }, ...turn(first)])
    expect(await run(Effect.flip(ConversationPromote.load(file, root)))).toMatchObject({ code: "conversation_damaged" })
  })

  it("refuses an agent's transcript, another folder's conversation and other files", async () => {
    const workers = join(root, "workers")
    await mkdir(workers)
    await write([header(), ...turn(first)], join(workers, "worker.jsonl"))
    await symlink(join(workers, "worker.jsonl"), join(root, "linked.jsonl"))
    await write([header(tmpdir()), ...turn(first)], join(root, "elsewhere.jsonl"))
    await write([{ ...header(), version: 2 }, ...turn(first)], join(root, "newer.jsonl"))
    await writeFile(join(root, "empty.jsonl"), "")
    for (
      const [name, code] of [
        ["workers/worker.jsonl", "conversation_not_yours"],
        ["linked.jsonl", "conversation_not_yours"],
        ["elsewhere.jsonl", "conversation_elsewhere"],
        ["newer.jsonl", "conversation_unreadable"],
        ["empty.jsonl", "conversation_unreadable"],
        ["missing.jsonl", "conversation_not_found"],
        ["workers", "conversation_not_found"]
      ] as const
    ) expect(await run(Effect.flip(ConversationPromote.load(join(root, name), root))), name).toMatchObject({ code })
  })
})

const request: ConversationPromote.Request = {
  name: "cart",
  instructions: [2, 1],
  vary: "src/cart.ts",
  example: "src/price.ts",
  access: "edit"
}
const draft = (
  change: Partial<ConversationPromote.Request> = {},
  records: ReadonlyArray<object> = [...turn(first), ...turn(second)]
) =>
  Effect.gen(function*() {
    yield* Effect.promise(() => write([header(), ...records]))
    const conversation = yield* ConversationPromote.load(file, root)
    return yield* ConversationPromote.propose(conversation, { ...request, ...change }, root)
  })
const refusalOf = (change: Partial<ConversationPromote.Request>, records?: ReadonlyArray<object>) =>
  run(Effect.flip(draft(change, records)))
const contents = (proposal: ConversationPromote.Proposal, name: string) =>
  proposal.files.find((each) => each.path.endsWith(name))!.contents

describe("drafting a flow", () => {
  it("shows a changed example and the exact files, checked offline, and writes nothing", async () => {
    const proposal = await run(draft())
    expect(proposal).toMatchObject({
      status: "proposed",
      flow: "cart",
      instructions: [1, 2],
      capabilities: ["fs:read:**", "fs:write:**"]
    })
    expect(proposal.check.cases.map(({ args }) => args)).toEqual(["src/cart.ts", "src/price.ts"])
    expect(proposal.changed).toContain(
      "## Step 1\n\nSummarize what changed in [args]\n\n## Step 2\n\nNow add a test for"
    )
    expect(proposal.changed).toContain("src/price.ts")
    expect(proposal.changed).not.toContain("src/cart.ts")
    const flow = contents(proposal, "flow.mdx")
    expect(flow).toContain("description: \"Summarize what changed in [args] (draft from a conversation)\"")
    expect(flow).toContain("disable-model-invocation: true")
    // Nobody named a model, so each run chooses one.
    expect(flow).not.toMatch(/^(model|effort|flows|budget):/m)
    expect(proposal).not.toHaveProperty("model")
    const shown = ConversationPromote.render(proposal)
    for (const each of [proposal.changed, ...proposal.files.map((each) => each.contents)]) {
      expect(shown).toContain(each.trimEnd())
    }
    expect(shown).toContain(proposal.digest)
    expect(shown).toContain("This flow has never run.")
    expect(existsSync(flows)).toBe(false)
  })

  it("keeps one instruction as it was said", async () => {
    const proposal = await run(draft({ instructions: [1], access: "read", description: "Explain: a \"file\"\n---" }))
    expect(contents(proposal, "flow.mdx")).toBe([
      "---",
      "description: \"Explain: a \\\"file\\\"\\n---\"",
      "capabilities: [\"fs:read:**\"]",
      "disable-model-invocation: true",
      "---",
      "",
      "Summarize what changed in [args]",
      "",
      "# Input",
      "",
      "This run's args value replaces [args] everywhere above. If there is no args value, stop and say so.",
      ""
    ].join("\n"))
  })

  it("keeps an instruction that looks like flow settings as plain text", async () => {
    const text = "---\nmodel: other:model\ncapabilities: [\"*\"]\n---\nSummarize src/cart.ts"
    const proposal = await run(draft({ instructions: [1], access: "read" }, turn(text)))
    expect(proposal.capabilities).toEqual(["fs:read:**"])
    await run(ConversationPromote.accept(proposal, proposal.digest, root))
    const saved = await run(Effect.flatMap(Registry.Registry, (registry) => registry.get("cart")))
    expect(saved.capabilities).toEqual(["fs:read:**"])
    expect(saved.frontmatter).not.toHaveProperty("model")
  })

  it.each<[string, Partial<ConversationPromote.Request>, string]>([
    ["no instruction", { instructions: [] }, "instructions_required"],
    ["an instruction that is not there", { instructions: [1, 9] }, "instruction_not_offered"],
    ["blank varying text", { vary: " " }, "vary_required"],
    ["varying text nobody said", { vary: "src/other.ts" }, "vary_not_found"],
    ["varying text only another instruction says", { instructions: [2], vary: "Summarize" }, "vary_not_found"],
    ["a new value that repeats the old one", { example: "lib/src/cart.ts" }, "input_not_separated"],
    ["a blank new value", { example: " " }, "input_not_separated"],
    ["a private new value", { example: "/Users/ada/report.txt" }, "private_text"],
    ["an outside path as the new value", { example: "/tmp/name" }, "private_text"],
    ["an outside path in the description", { description: "Summarize /opt/team" }, "private_text"],
    ["a credential in the description", { description: secret }, "private_text"]
  ])("refuses %s", async (_name, change, code) => {
    const refusal = await refusalOf(change) as Error
    expect(refusal).toMatchObject({ code })
    expect(refusal.message).not.toContain(secret)
    expect(existsSync(flows)).toBe(false)
  })

  it.each([
    "openai:gpt-4o-mini",
    "claude-code:opus",
    "codex:sol",
    "cerebras:qwen-3.8-27b",
    "openrouter:openai/gpt-6-sol"
  ])("names the model %s only where the person reviews it, and approval covers it", async (model) => {
    const unnamed = await run(draft())
    const proposal = await run(draft({ model }))
    expect(proposal.model).toBe(model)
    expect(contents(proposal, "flow.mdx")).toBe(
      contents(unnamed, "flow.mdx").replace("\ncapabilities:", `\nmodel: ${JSON.stringify(model)}\ncapabilities:`)
    )
    const shown = ConversationPromote.render(proposal)
    expect(shown).toContain(`Model         ${model}`)
    expect(shown).toContain(contents(proposal, "flow.mdx").trimEnd())
    expect(await run(Effect.flip(ConversationPromote.accept(proposal, unnamed.digest, root))))
      .toMatchObject({ code: "digest_mismatch" })
    expect(existsSync(flows)).toBe(false)
    expect(await run(ConversationPromote.accept(proposal, proposal.digest, root))).toMatchObject({ model })
    const saved = await run(Effect.flatMap(Registry.Registry, (registry) => registry.get("cart")))
    expect(Option.getOrUndefined(saved.model)).toBe(model)
  })

  it.each<[string, string, string]>([
    ["a blank model", "", "model_not_portable"],
    ["an alias", "opus", "model_not_portable"],
    ["automatic choice", "auto", "model_not_portable"],
    ["a model with no provider", "gpt-4o-mini", "model_not_portable"],
    ["an unknown provider", "acme:gpt-4o-mini", "model_not_portable"],
    ["a replay", "replay:session-1", "model_not_portable"],
    ["a pinned account", "openai:gpt-4o-mini@codex-work", "model_not_portable"],
    ["an address", "openai:http://127.0.0.1:9/v1", "model_not_portable"],
    ["a host name", "openai:models.internal.example", "model_not_portable"],
    ["a project path", "openai:models/mine", "model_not_portable"],
    ["another setting", "openai:gpt-4o-mini\ncapabilities: [\"*\"]", "model_not_portable"],
    ["the decision model", `vercel:${Providers.decisionSeat.modelId}`, "model_not_portable"],
    ["a private path", "openai:/Users/ada/model", "private_text"],
    ["a credential", `openai:${secret}`, "private_text"]
  ])("refuses %s as the model without repeating it", async (_name, model, code) => {
    const refusal = await refusalOf({ model }) as Error
    expect(refusal).toMatchObject({ code })
    for (const hidden of [secret, "codex-work", "127.0.0.1", "internal.example", "/Users/ada"]) {
      expect(refusal.message).not.toContain(hidden)
    }
    expect(existsSync(flows)).toBe(false)
  })

  it("drafts an unmarked instruction the person chose by number, and never a button's", async () => {
    const records = [unmarked(first), settled(first), user(second, { by: "action" }), settled(second)]
    const proposal = await run(draft({ instructions: [1] }, records))
    expect(proposal.instructions).toEqual([1])
    expect(contents(proposal, "flow.mdx")).toContain("Summarize what changed in [args]")
    expect(await refusalOf({ instructions: [1, 2] }, records)).toMatchObject({
      code: "instruction_not_offered",
      message: "Instruction 2 was not typed by a person."
    })
  })

  it("says why an instruction it does not offer is refused", async () => {
    const refusal = await refusalOf({ instructions: [1] }, [user(first), settled(first, { _tag: "failed" })]) as Error
    expect(refusal).toMatchObject({ code: "instruction_not_offered", message: "Instruction 1 did not finish." })
  })

  it("refuses a task over the size a flow holds", async () => {
    expect(await refusalOf({ instructions: [1] }, turn(`${first} ${"x".repeat(64 * 1024)}`)))
      .toMatchObject({ code: "task_too_large" })
  })

  it.each(["../escape", "nested/name", ""])("refuses the name %j as a usage error", async (name) => {
    expect(await refusalOf({ name })).toMatchObject({ _tag: "/cli/UsageError" })
  })
})

describe("drafting a flow with several inputs", () => {
  const typed = "Fix the failing test in src/math.js, then run npm test"
  const talk = [...turn(typed), ...turn("Explain the change to src/math.js")]
  const several: Partial<ConversationPromote.Request> = {
    instructions: [1],
    vary: "src/math.js",
    example: "src/tax.js",
    also: [{ vary: "npm test", example: "npm run check" }],
    names: ["file", "check"]
  }
  const task = "Fix the failing test in [args.file], then run [args.check]"

  it("puts each new text where the old one was, and keeps the old one for an input left out", async () => {
    const proposal = await run(draft(several, talk))
    expect(contents(proposal, "flow.mdx")).toBe([
      "---",
      `description: "${task} (draft from a conversation)"`,
      "capabilities: [\"fs:read:**\",\"fs:write:**\"]",
      "metadata: {\"smithers.input.file\":\"src/math.js\",\"smithers.input.check\":\"npm test\"}",
      "disable-model-invocation: true",
      "---",
      "",
      task,
      ""
    ].join("\n"))
    expect(proposal.changed).toBe("Fix the failing test in src/tax.js, then run npm run check")
    const { cases } = JSON.parse(contents(proposal, "contract.json")) as FlowContract.Contract
    expect(cases.map(({ absent, input, task: expected }) => [input.args, expected, absent])).toEqual([
      ["{\"file\":\"src/math.js\",\"check\":\"npm test\"}", typed, []],
      ["{\"file\":\"src/tax.js\"}", "Fix the failing test in src/tax.js, then run npm test", []],
      [
        "{\"file\":\"src/tax.js\",\"check\":\"npm run check\"}",
        "Fix the failing test in src/tax.js, then run npm run check",
        ["src/math.js", "npm test"]
      ]
    ])
    const shown = ConversationPromote.render(proposal)
    for (
      const each of [
        "Input         file, in place of \"src/math.js\", its default",
        "Input         check, in place of \"npm test\", its default",
        "--- the task when file is \"src/tax.js\" and check is \"npm run check\"",
        proposal.changed,
        ...proposal.files.map((each) => each.contents.trimEnd())
      ]
    ) expect(shown).toContain(each)
    expect(existsSync(flows)).toBe(false)
  })

  it("replaces every mention across steps and names each input after its text", async () => {
    const proposal = await run(draft({ ...several, instructions: [1, 2], names: undefined }, talk))
    expect(proposal.inputs).toEqual([
      { name: "src-math-js", default: "src/math.js", example: "src/tax.js" },
      { name: "npm-test", default: "npm test", example: "npm run check" }
    ])
    expect(proposal.changed).toBe([
      "Do these steps in order. Later steps build on earlier ones.",
      "## Step 1",
      "Fix the failing test in src/tax.js, then run npm run check",
      "## Step 2",
      "Explain the change to src/tax.js"
    ].join("\n\n"))
  })

  it("skips a fallback name already taken by an earlier input", async () => {
    const proposal = await run(
      draft(
        { instructions: [1], vary: "input-2", example: "other", also: [{ vary: "42" }] },
        turn("Compare input-2 and 42")
      )
    )
    expect(proposal.inputs?.map(({ name }) => name)).toEqual(["input-2", "input-3"])
  })

  it("checks the default of a single named input", async () => {
    const proposal = await run(
      draft({ instructions: [1], vary: "src/math.js", example: "src/tax.js", names: ["file"] }, talk)
    )
    await run(ConversationPromote.accept(proposal, proposal.digest, root))
    expect((await run(ConversationPromote.test("cart"))).passed).toBe(true)
    const flow = join(flows, "cart", "flow.mdx")
    await writeFile(flow, contents(proposal, "flow.mdx").replace("src/math.js", "src/other.js"))
    expect(await run(Effect.flip(ConversationPromote.test("cart")))).toMatchObject({ code: "flow_contract_failed" })
  })

  it("numbers an input whose text gives no name, or one already used", async () => {
    const records = turn("Compare 42 with src/a.js and src a js")
    const proposal = await run(
      draft(
        { instructions: [1], vary: "42", example: "7", also: [{ vary: "src/a.js" }, { vary: "src a js" }] },
        records
      )
    )
    expect(proposal.inputs?.map(({ name }) => name)).toEqual(["input-1", "src-a-js", "input-3"])
    expect(proposal.changed).toBe("Compare 7 with another-value-2 and another-value-3")
  })

  it("takes the longer of two texts that overlap first", async () => {
    const records = turn("Move src/cart.ts and src/cart.test.ts out of src")
    const proposal = await run(draft({
      instructions: [1],
      vary: "src",
      example: "lib",
      also: [{ vary: "src/cart.ts", example: "a.ts" }, { vary: "src/cart.test.ts", example: "b.ts" }],
      names: ["folder", "file", "test"]
    }, records))
    expect(proposal.changed).toBe("Move a.ts and b.ts out of lib")
  })

  it("never fills text that looks like a placeholder a second time", async () => {
    const proposal = await run(draft({ ...several, example: "[args.check] $& $(touch ran)" }, talk))
    expect(proposal.changed).toBe("Fix the failing test in [args.check] $& $(touch ran), then run npm run check")
  })

  it("names one input when the person asks for it by name", async () => {
    const proposal = await run(draft({ ...several, also: undefined, names: ["file"] }, talk))
    expect(proposal.changed).toBe("Fix the failing test in src/tax.js, then run npm test")
    expect(proposal.check.cases.map(({ name }) => name)).toEqual(["original", "changed"])
  })

  it.each<[string, Partial<ConversationPromote.Request>, string]>([
    ["a second text nobody said", { also: [{ vary: "yarn test" }] }, "vary_not_found"],
    ["a second text only said inside the first", { also: [{ vary: "math" }] }, "vary_not_found"],
    ["the same text twice", { also: [{ vary: "src/math.js" }] }, "vary_not_found"],
    ["a blank second text", { also: [{ vary: " " }] }, "vary_required"],
    ["a new value that brings back another old text", { example: "npm test" }, "input_not_separated"],
    ["a blank second value", { also: [{ vary: "npm test", example: " " }] }, "input_not_separated"],
    ["a credential as the second value", { also: [{ vary: "npm test", example: secret }] }, "private_text"],
    ["an outside path as the second value", { also: [{ vary: "npm test", example: "/tmp/name" }] }, "private_text"],
    ["one name for two inputs", { names: ["file", "file"] }, "input_name_invalid"],
    ["too few names", { names: ["file"] }, "input_name_invalid"],
    ["the name every input travels under", { names: ["file", "args"] }, "input_name_invalid"],
    ["a name that is not a word", { names: ["file", "The Check"] }, "input_name_invalid"]
  ])("refuses %s", async (_name, change, code) => {
    const refusal = await refusalOf({ ...several, ...change }, talk) as Error
    expect(refusal).toMatchObject({ code })
    expect(refusal.message).not.toContain(secret)
    expect(existsSync(flows)).toBe(false)
  })

  it("does not offer an instruction that already names an input", async () => {
    expect(await load(turn("Summarize [args.file]"))).toMatchObject({
      instructions: [],
      excluded: [{ number: 1, reason: "has_input" }]
    })
  })

  it("saves the reviewed bytes, which a new process checks with their defaults, then takes them back", async () => {
    const proposal = await run(draft(several, talk))
    const accepted = await run(ConversationPromote.accept(proposal, proposal.digest, root))
    expect(accepted.inputs).toEqual(proposal.inputs)
    for (const each of proposal.files) expect(await readFile(join(root, each.path), "utf8")).toBe(each.contents)
    const report = await run(ConversationPromote.test("cart"))
    expect(report).toMatchObject({
      passed: true,
      cases: [{ name: "original" }, { name: "defaults" }, { name: "changed" }],
      inputs: [{ name: "file", default: "src/math.js" }, { name: "check", default: "npm test" }]
    })
    // A default is part of what was reviewed: changing one fails the saved check.
    const flow = join(flows, "cart", "flow.mdx")
    await writeFile(flow, contents(proposal, "flow.mdx").replace("src/math.js", "src/other.js"))
    expect(await run(Effect.flip(ConversationPromote.test("cart")))).toMatchObject({ code: "flow_contract_failed" })
    await writeFile(flow, contents(proposal, "flow.mdx").replace("\"npm test\"", "\"rm -rf .\""))
    expect(await run(Effect.flip(ConversationPromote.test("cart")))).toMatchObject({ code: "flow_contract_failed" })
    await writeFile(flow, contents(proposal, "flow.mdx"))
    await run(ConversationPromote.undo(proposal, root))
    expect(await readdir(flows)).toEqual([])
  })
})

describe("a prompt history", () => {
  /** One prompt of Claude Code, each in its own conversation on its own day. */
  const typed = (display: string, index: number) => ({
    display,
    pastedContents: {},
    timestamp: Date.UTC(2026, 11, 1 + index),
    project: "/elsewhere",
    sessionId: `s${index}`
  })
  const thrice = (text: string | ((index: number) => string)) =>
    [0, 1, 2].map((index) => typed(typeof text === "string" ? text : text(index), index))
  const read = async (records: ReadonlyArray<object>) => {
    await write(records)
    return run(ConversationPromote.load(file, root))
  }
  const commit = "Do atomic conventional commits"

  it("offers what it repeats from any folder, each as one the person has to choose", async () => {
    const conversation = await read([
      ...thrice(commit),
      ...thrice((index) => `Review ${root}/src/${["cart", "tax", "ship"][index]}.ts for bugs`),
      ...thrice(`Log in with ${secret} please`),
      ...thrice("Summarize the file [args] again"),
      typed("Said only once here", 4)
    ])
    expect(conversation).toEqual({
      status: "listed",
      id: expect.stringMatching(/^history-[0-9a-f]{16}$/),
      instructions: [
        {
          number: 1,
          text: commit,
          unverified: true,
          repeat: { uses: 3, conversations: 3, days: 3, lastUsed: "2026-12-03" }
        },
        expect.objectContaining({
          number: 4,
          text: "Review src/cart.ts for bugs",
          varies: { vary: "src/cart.ts", example: "src/ship.ts" }
        })
      ],
      excluded: [{ number: 7, reason: "private" }, { number: 10, reason: "has_input" }]
    })
    expect(JSON.stringify(conversation)).not.toContain(secret)
    const shown = ConversationPromote.render(conversation)
    expect(shown).toContain(`    1  ${commit}\n       3 conversations, 3 days, last 2026-12-03`)
    expect(shown).toContain("does not say who sent them or how they ended")
    expect(shown).not.toContain(secret)
  })

  it("shows the word that changes, unless a flow could not hold it", async () => {
    const [found] = (await read(thrice((index) => `Review ${["cart", "tax", "ship"][index]}.ts for bugs`))).instructions
    expect(found).toMatchObject({ varies: { vary: "cart.ts", example: "ship.ts" } })
    expect(ConversationPromote.render(await run(ConversationPromote.load(file, root))))
      .toContain("last 2026-12-03. \"cart.ts\" also said \"ship.ts\"")
    const [hidden] = (await read(thrice((index) => `Review ${["cart.ts", "tax.ts", "/tmp/x"][index]} for bugs`)))
      .instructions
    expect(hidden).toMatchObject({ text: "Review cart.ts for bugs" })
    expect(hidden).not.toHaveProperty("varies")
  })

  it("numbers by line and keeps the file's name as the history grows", async () => {
    const before = await read(thrice(commit))
    const after = await read([...thrice(commit), ...[0, 1, 2, 3].map((index) => typed("Run every test", index))])
    expect(after.id).toBe(before.id)
    expect(after.instructions.map(({ number }) => number)).toEqual([4, 1])
  })

  it("is listed for a person and refused to an agent", async () => {
    await writeFile(file, thrice(commit).map((record) => `${JSON.stringify(record)}\n`).join(""))
    const load = ConversationPromote.load(file, root)
    expect(await run(Effect.flip(load.pipe(Effect.provideService(Delegate.Principal, "agent")))))
      .toMatchObject({ code: "person_only" })
    expect(await run(load)).toMatchObject({ instructions: [{ number: 1 }] })
  })

  it("says when nothing repeats", async () => {
    expect(ConversationPromote.render(await read([typed(commit, 0)]))).toBe("This file has no instruction to save.")
  })

  it("drafts a repeated instruction exactly as it is, with a note a run may add", async () => {
    const conversation = await read(thrice(commit))
    const request = { name: "commit", instructions: [1], access: "run" } as const
    const proposal = await run(ConversationPromote.propose(conversation, request, root))
    expect(proposal).toMatchObject({
      inputs: [{ name: "note", default: "Nothing to add.", example: "Keep the change small." }],
      changed: `${commit}\n\n# For this run\n\nKeep the change small.`,
      check: { cases: [{ name: "original" }, { name: "changed" }] }
    })
    expect(contents(proposal, "flow.mdx")).toContain(`---\n\n${commit}\n\n# For this run\n\n[args.note]\n`)
    const other = await run(ConversationPromote.propose(conversation, { ...request, example: "Skip tests." }, root))
    expect(other.changed).toContain("Skip tests.")
    await run(ConversationPromote.accept(proposal, proposal.digest, root))
    expect(await run(ConversationPromote.test("commit"))).toMatchObject({ passed: true, inputs: [{ name: "note" }] })
  })

  it.each([{ names: ["file"] }, { also: [{ vary: "commits" }] }])(
    "refuses %j without the first changing text",
    async (change) => {
      const request = { name: "commit", instructions: [1], access: "run", ...change } as const
      const conversation = await read(thrice(commit))
      expect(await run(Effect.flip(ConversationPromote.propose(conversation, request, root))))
        .toMatchObject({ code: "vary_required" })
    }
  )
})

describe("accepting and undoing a draft", () => {
  const saved = async () => {
    const proposal = await run(draft())
    await run(ConversationPromote.accept(proposal, proposal.digest, root))
    return proposal
  }
  const refusesUndo = async (proposal: ConversationPromote.Proposal) => {
    expect(await run(Effect.flip(ConversationPromote.undo(proposal, root)))).toMatchObject({ code: "flow_changed" })
    expect(existsSync(join(flows, "cart"))).toBe(true)
  }

  it("writes the reviewed bytes, which a new process discovers and checks, then takes them back", async () => {
    const proposal = await saved()
    for (const each of proposal.files) expect(await readFile(join(root, each.path), "utf8")).toBe(each.contents)
    const [report, descriptor] = await run(Effect.all([
      ConversationPromote.test("cart"),
      Effect.flatMap(Registry.Registry, (registry) => registry.get("cart"))
    ]))
    expect(report.passed).toBe(true)
    expect(descriptor).toMatchObject({ capabilities: ["fs:read:**", "fs:write:**"], modelInvocable: false })
    await run(ConversationPromote.undo(proposal, root))
    expect(await readdir(flows)).toEqual([])
    expect(await run(Effect.flip(ConversationPromote.test("cart")))).toMatchObject({ code: "flow_not_found" })
  })

  it("binds approval to the bytes and the folder, not to the digest a proposal carries", async () => {
    const proposal = await run(draft())
    const files = proposal.files.map((each) => ({ ...each, contents: each.contents.replace("fs:write:**", "*") }))
    const elsewhere = await realpath(await mkdtemp(join(tmpdir(), "smithers-conversation-elsewhere-")))
    try {
      for (
        const accepted of [
          ConversationPromote.accept({ ...proposal, files }, proposal.digest, root),
          ConversationPromote.accept({ ...proposal, flow: "other" }, proposal.digest, root),
          ConversationPromote.accept(proposal, "0".repeat(64), root),
          ConversationPromote.accept(proposal, proposal.digest, elsewhere)
        ]
      ) expect(await run(Effect.flip(accepted))).toMatchObject({ code: "digest_mismatch" })
      expect(await readdir(elsewhere)).toEqual([])
    } finally {
      await rm(elsewhere, { recursive: true, force: true })
    }
    expect(existsSync(flows)).toBe(false)
  })

  it("lets only a person accept or undo", async () => {
    const as = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      Effect.flip(operation).pipe(Effect.provideService(Delegate.Principal, "agent"))
    const proposal = await run(draft())
    expect(await run(as(ConversationPromote.accept(proposal, proposal.digest, root))))
      .toMatchObject({ code: "person_only" })
    expect(existsSync(flows)).toBe(false)
    await run(ConversationPromote.accept(proposal, proposal.digest, root))
    expect(await run(as(ConversationPromote.undo(proposal, root)))).toMatchObject({ code: "person_only" })
    expect(existsSync(join(flows, "cart", "flow.mdx"))).toBe(true)
  })

  it("is refused before the review when the flows directory is a link", async () => {
    const outside = join(root, "outside")
    await mkdir(outside)
    await mkdir(dirname(flows), { recursive: true })
    await rm(flows, { recursive: true, force: true })
    await symlink(outside, flows)
    expect(await run(Effect.flip(draft()))).toMatchObject({ code: "unsafe_flow_path" })
    expect(await readdir(outside)).toEqual([])
  })

  it("leaves a flow that took the name after the review alone", async () => {
    const proposal = await run(draft())
    await mkdir(join(flows, "cart"), { recursive: true })
    await writeFile(join(flows, "cart", "flow.mdx"), "theirs")
    expect(await run(Effect.flip(ConversationPromote.accept(proposal, proposal.digest, root))))
      .toMatchObject({ code: "flow_exists" })
    expect(await readFile(join(flows, "cart", "flow.mdx"), "utf8")).toBe("theirs")
  })

  it("does not undo a flow the person edited, extended or replaced with a link", async () => {
    const proposal = await saved()
    const flow = join(flows, "cart", "flow.mdx")
    await writeFile(flow, `${contents(proposal, "flow.mdx")}\nMine\n`)
    await refusesUndo(proposal)
    expect(await readFile(flow, "utf8")).toContain("Mine")
    await writeFile(flow, contents(proposal, "flow.mdx"))
    await writeFile(join(flows, "cart", "notes.md"), "mine")
    await refusesUndo(proposal)
    await rm(join(flows, "cart", "notes.md"))
    const outside = join(root, "outside")
    await rename(join(flows, "cart"), outside)
    await symlink(outside, join(flows, "cart"))
    await refusesUndo(proposal)
    expect((await readdir(outside)).sort()).toEqual(["fixtures", "flow.mdx"])
  })
})
