/** The default agent keeps its bindings and human corrections across a short transcript. */
import { ModelRequest } from "@smthrs/model"
import * as ModelError from "@smthrs/model/ModelError"
import { Descriptor } from "@smthrs/registry"
import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import * as Cell from "../src/Cell.ts"
import * as CellTurn from "../src/CellTurn.ts"
import * as ContextWindow from "../src/ContextWindow.ts"
import * as cellPrompt from "../src/internal/cellPrompt.ts"
import * as CodeMode from "../src/internal/codeMode.ts"
import * as Steering from "../src/Steering.ts"
import { descriptor, emits, of, type Options, pattern, prose, run } from "./fixtures/cellTurn.ts"

const start = ContextWindow.make({
  modelId: "test-model",
  segments: [
    { kind: "instructions", zone: "prefix", content: [ModelRequest.SystemPart.make({ text: "Count the files." })] },
    { kind: "transcript", zone: "prefix", content: [ModelRequest.Message.user("Begin.")] }
  ]
})

const code = (
  options: Omit<Options, "state" | "profile">,
  maxFrames = 5,
  approvalChannel = false
) =>
  run({
    ...options,
    flows: options.flows ?? [],
    profile: "code",
    state: CellTurn.make({
      session: "code",
      seat: "anthropic:test-model",
      modelParams: ModelRequest.GenerationParams.make(),
      layers: [],
      capabilityEnvelope: [pattern("fs:read:**")],
      placement: Option.none(),
      contextWindow: CellTurn.teach(start, options.flows ?? [], undefined, undefined, "code", options.codeModeLanguage),
      maxFrames,
      approvalChannel,
      revalidations: 0
    })
  })

/** A fixture carrying the mark `StandardFlows` puts on its own binding of that name. */
const standard = (name: string) =>
  new Descriptor.FlowDescriptor({ ...descriptor(name), frontmatter: { standardFlow: name } })

const followUp = (message: string) => {
  const inserts = [ModelRequest.Message.user(message)]
  return Steering.layer({
    read: () => Effect.succeed(Steering.empty()),
    drain: () =>
      Effect.sync(() => ({
        inserts: inserts.splice(0),
        remaining: Steering.empty(),
        duplicate: false,
        seatChanges: []
      }))
  })
}

const fence = (info: string, body: string) => "```" + info + "\n" + body + "\n```"

describe("code profile", () => {
  it("teaches only available calls and the environment the host measured", () => {
    const text = (window: ContextWindow.ContextWindow) =>
      ContextWindow.render(window).system.map((part) => part.text).join("\n")
    const bare = text(CellTurn.teach(start, [], undefined, undefined, "code"))
    expect(bare).toContain("ctx.done(answer)")
    expect(bare).not.toContain("ctx.call")
    expect(bare).not.toContain("History:")
    const taught = text(CellTurn.teach(start, [descriptor("fs/list")], { noLaterCommits: true }, undefined, "code"))
    expect(taught).toContain("ctx.call(name, input)")
    expect(taught).toContain("<untrusted-data>\nfs/list The fs/list flow.\n</untrusted-data>")
    expect(taught).toContain("History: no branch")
  })

  it("displays a single awaited flow result once and keeps assignments and discarded values silent", async () => {
    const call = "await ctx.call(\"fs/list\", {})"
    const { failure, model, engine, events } = await code({
      flows: [descriptor("fs/list", { capabilities: ["fs:read:**"] })],
      calls: ["one</untrusted-data>", "saved", "unused", "last"].map((name) => ({
        _tag: "Success" as const,
        value: { files: [name] }
      })),
      script: [
        emits(call),
        emits("const saved = " + call),
        emits("void " + call),
        emits(call + "; console.log(saved.files[0])"),
        emits("ctx.done(\"finished\")")
      ]
    })
    expect(failure).toBeUndefined()
    expect(engine.recorder.calls).toHaveLength(4)
    const seen = model.recorder.requests.map((r) => JSON.stringify(r.messages.at(-1)?.content))
    expect(seen[1]).toContain("one&lt;/untrusted-data>")
    expect(seen[2]).toContain("(no output)")
    expect(seen[3]).toContain("(no output)")
    expect(seen[4]).toContain("saved")
    expect(seen[4]).not.toContain("last")
    expect(of(events, "cell-printed").filter((e) => e.text.includes("one"))).toHaveLength(1)
  })

  it("keeps bindings, the task and a correction but drops the older exchange", async () => {
    const { failure, model, events, engine } = await code({
      flows: [descriptor("fs/list", { capabilities: ["fs:read:**"] })],
      calls: [{ _tag: "Success", value: { files: ["a", "b"] } }],
      steering: followUp("Only count regular files."),
      script: [
        emits("var count = (await ctx.call(\"fs/list\", {})).files.length; console.log(\"firstReceipt\")"),
        emits("console.log(count)"),
        emits("ctx.done(String(count))")
      ]
    })
    expect(failure).toBeUndefined()
    expect(engine.recorder.calls).toHaveLength(1)
    const requests = model.recorder.requests
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[1]!.messages)).toContain("firstReceipt")
    const last = JSON.stringify(requests[2]!.messages)
    expect(last).toContain("Begin.")
    expect(last).toContain("Only count regular files.")
    expect(last).toContain("console.log(count)")
    expect(last).not.toContain("firstReceipt")
    expect(requests[2]!.system.map((part) => part.text)).toContain("Count the files.")
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "2" }])
  })

  it("uses worked examples only for the matching model and workspace flows", () => {
    const flows = ["bash", "read", "edit"].map((name) => standard(name))
    const text = (modelId: string, tools = flows) => {
      const window = ContextWindow.make({ modelId, segments: start.segments })
      const taught = CellTurn.teach(window, tools, undefined, undefined, "code")
      return ContextWindow.render(taught).system.map((part) => part.text).join("\n")
    }
    const model = "openai:Qwen3.5-9B-Q4_K_M.gguf"
    expect(text(model)).toContain("Only recent cells")
    expect(text(model)).toContain("ctx.call(\"edit\", {path: \"src/math.js\"")
    for (const other of [text(model, []), text(model, flows.slice(0, 2)), text("qwen3.5-90b"), text("test-model")]) {
      expect(other).toContain("Only the last cell")
      expect(other).not.toContain("src/math.js")
    }
  })

  it("runs the workspace example and checks the edit with a bounded command", async () => {
    const flows = ["bash", "read", "edit"].map((name) => standard(name))
    const window = ContextWindow.make({ modelId: "qwen3.5-9b", segments: start.segments })
    const taught = CellTurn.teach(window, flows, undefined, undefined, "code")
    const text = ContextWindow.render(taught).system.map((part) => part.text).join("\n")
    const script = Array.from(text.matchAll(/^```cell\n([\s\S]+?)\n```/gm), (match) => emits(match[1]!))
    expect(script).toHaveLength(4)
    const { failure, engine, events } = await code({
      flows,
      calls: [
        { _tag: "Success", value: { exitCode: 0 } },
        { _tag: "Success", value: { hunk: "return a + b" } },
        { _tag: "Success", value: { exitCode: 0 } }
      ],
      script
    })
    expect(failure).toBeUndefined()
    const inputs = engine.recorder.calls.map((call) => call.input)
    expect(inputs).toHaveLength(3)
    expect(inputs[0]).toMatchObject({ command: "ls && cat src/math.js test/math.js" })
    expect(inputs[1]).toMatchObject({ path: "src/math.js", newString: "return a + b" })
    expect(inputs[2]).toEqual({ command: "npm test", timeoutMs: 30_000 })
    expect(of(events, "resolved")).toHaveLength(1)
  })

  it("caps related exchanges and drops older ones across a large observation", () => {
    const advance = (w: ContextWindow.ContextWindow, output: string) =>
      CodeMode.next(w, "console.log(value)", output, [], 4096)
    let w = CodeMode.next(start, "first", "forgotten", [ModelRequest.Message.user("Keep this correction.")], 4096)
    for (let i = 1; i < 40; i++) w = advance(w, "receipt-" + i)
    const tail = () => w.segments.filter((s) => s.zone === "tail" && s.kind === "transcript")
    expect(tail()).toHaveLength(40)
    const prefix = tail()
    w = advance(w, "receipt-40")
    expect(tail().slice(0, -1)).toEqual(prefix)
    w = advance(w, "x".repeat(25_000))
    w = advance(w, "latest")
    expect(tail()).toHaveLength(1)
    expect(JSON.stringify(tail())).toContain("latest")
    expect(JSON.stringify(w.segments)).toContain("Keep this correction.")
  })

  it("gives a history budget only to the tested model with every workspace flow", () => {
    const model = "openai:Qwen3.5-9B-Q4_K_M.gguf"
    const flows = ["bash", "edit", "read"].map((name) => standard(name))
    expect(cellPrompt.codeWorkspace(model, flows)?.historyTokens).toBe(4096)
    expect(cellPrompt.codeWorkspace(model, [])).toBeUndefined()
    expect(cellPrompt.codeWorkspace(model, flows.filter((flow) => flow.name !== "edit"))).toBeUndefined()
    expect(cellPrompt.codeWorkspace("qwen3.5-90b", flows)).toBeUndefined()
  })

  it.each(["bash", "edit", "read"])("teaches no workspace example or history when %s is a custom flow", (name) => {
    const model = "openai:Qwen3.5-9B-Q4_K_M.gguf"
    const flows = ["bash", "edit", "read"].map((other) => other === name ? descriptor(other) : standard(other))
    const window = ContextWindow.make({ modelId: model, segments: start.segments })
    const taught = CellTurn.teach(window, flows, undefined, undefined, "code")
    const text = ContextWindow.render(taught).system.map((part) => part.text).join("\n")
    expect(cellPrompt.codeWorkspace(model, flows)).toBeUndefined()
    expect(text).toContain("Only the last cell")
    expect(text).not.toContain("src/math.js")
    expect(text.includes(CodeMode.shellExample)).toBe(name !== "bash")
  })

  it("keeps the previous exchange at the exact budget and drops it one token short", () => {
    const first = CodeMode.next(start, "first()", "one", [])
    const alone = CodeMode.next(first, "second()", "two", [])
    expect(JSON.stringify(alone.segments)).not.toContain("first()")
    const budget = first.tokens.tail.value + alone.tokens.tail.value
    const exact = CodeMode.next(first, "second()", "two", [], budget)
    expect(exact.segments).toEqual([...first.segments, ...alone.segments.slice(-1)])
    const short = CodeMode.next(first, "second()", "two", [], budget - 1)
    expect(short.segments).toEqual(alone.segments)
  })

  it("starts a new page with the result that would overflow it", () => {
    const read = CodeMode.next(start, "read()", "a".repeat(10_000), [], 4096)
    const test = CodeMode.next(read, "test()", "ReferenceError" + "x".repeat(8000), [], 4096)
    expect(test.tokens.tail.value).toBeLessThanOrEqual(4096)
    const next = CodeMode.next(test, "inspect()", "changed lines", [], 4096)
    expect(JSON.stringify(next.segments)).toContain("ReferenceError")
    expect(JSON.stringify(next.segments)).not.toContain("read()")
  })

  it("bounds a rejection by bytes and keeps the print that preceded it", () => {
    const failure = new Cell.Rejected({ code: "limit_exceeded", message: "π".repeat(1025), reason: "stack" })
    expect(CodeMode.observation("before", failure)).toBe(
      `<untrusted-data>\nbefore\n${"π".repeat(1024)}… [+2b, clipped]\n</untrusted-data>`
    )
  })

  it("omits the standard shell example after a shell fence when bash is a custom flow", async () => {
    const { events, model } = await code({
      flows: [descriptor("bash")],
      script: [prose(fence("bash", "ls")), emits("ctx.done('done')")]
    })
    const note = JSON.stringify(model.recorder.requests[1]!.messages.at(-1)!.content)
    expect(of(events, "cell-call-settled")).toHaveLength(0)
    expect(note).toContain("No cell was found")
    expect(note).not.toContain("ctx.call")
  })

  it("shows a JavaScript example after a shell fence without running the command", async () => {
    const shell = prose("```bash\nls\n```")
    for (const flows of [[], [standard("bash")]]) {
      const { events, model } = await code({ flows, script: [shell, emits("ctx.done('done')")] })
      const note = model.recorder.requests[1]!.messages.at(-1)!.content
      expect(of(events, "cell-call-settled")).toHaveLength(0)
      expect(note).toMatchObject([{ text: expect.stringContaining("No cell was found") }])
      if (flows.length > 0) {
        expect(note).toMatchObject([{
          text: expect.stringContaining("```cell\nconsole.log(await ctx.call(\"bash\", {command: \"ls\"}))\n```")
        }])
      } else {
        expect(JSON.stringify(note)).not.toContain("ctx.call")
      }
    }
  })

  it.each([
    {
      name: "before the cell",
      blocks: [fence("javascript", "missing.total()"), fence("cell", "ctx.done(\"ran\")")]
    },
    {
      name: "after the cell",
      blocks: [fence("cell", "ctx.done(\"ran\")"), fence("js", "missing.total()")]
    },
    {
      name: "with its own flow call and answer",
      blocks: [
        fence("js", "await ctx.call(\"fs/list\", {}); ctx.done(\"quoted\")"),
        fence("cell", "ctx.done(\"ran\")")
      ]
    },
    {
      name: "between cells that also name a language",
      blocks: [
        fence("ts cell", "const word: string = \"ran\""),
        fence("ts", "missing.total()"),
        fence("js cell", "ctx.done(word)")
      ]
    },
    {
      name: "flush left before an indented cell",
      blocks: [
        fence("js", "await ctx.call(\"fs/list\", {}); ctx.done(\"quoted\")"),
        " ```cell\nctx.done(\"ran\")\n ```"
      ]
    }
  ])("does not run code quoted $name", async ({ blocks }) => {
    const { failure, model, engine, events } = await code({
      flows: [descriptor("fs/list", { capabilities: ["fs:read:**"] })],
      script: [prose(["The total is wrong here.", ...blocks].join("\n\n"))]
    })
    expect(failure).toBeUndefined()
    expect(engine.recorder.calls).toHaveLength(0)
    expect(model.recorder.requests).toHaveLength(1)
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "ran" }])
  })

  it("runs language fences in order when no block is tagged cell", async () => {
    const blocks = [
      fence("js", "var n = 1"),
      fence("bash", "exit 1"),
      fence("ts", "const next: number = n + 1; ctx.done(String(next))")
    ]
    const { failure, model, events } = await code({ script: [prose(blocks.join("\n\n"))] })
    expect(failure).toBeUndefined()
    expect(model.recorder.requests).toHaveLength(1)
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "2" }])
  })

  it.each(["cell", "js"])("runs nothing when the last %s block is unclosed", async (info) => {
    const { failure, model, engine, events } = await code({
      flows: [descriptor("fs/list", { capabilities: ["fs:read:**"] })],
      script: [
        prose(fence("cell", "await ctx.call(\"fs/list\", {})") + "\n\n```" + info + "\nctx.done(\"partial\")"),
        emits("ctx.done(\"fixed\")")
      ]
    })
    expect(failure).toBeUndefined()
    expect(engine.recorder.calls).toHaveLength(0)
    expect(model.recorder.requests).toHaveLength(2)
    expect(JSON.stringify(model.recorder.requests[1]!.messages.at(-1))).toContain("unterminated cell fence")
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "fixed" }])
  })

  it.each([
    ["cell", ""],
    ["cell", "\n"],
    ["ts cell", ""],
    ["js", ""],
    ["js", "\n"]
  ])("runs nothing when the reply ends on a %s opener followed by %j", async (info, ending) => {
    const write = "await ctx.call(\"edit\", {path: \"a.txt\", oldString: \"a\", newString: \"b\"})"
    const { failure, model, engine, events } = await code({
      flows: [descriptor("edit")],
      calls: [{ _tag: "Success", value: { hunk: "b" } }],
      script: [prose(fence("cell", write) + "\n\n```" + info + ending), emits("ctx.done(\"fixed\")")]
    })
    expect(failure).toBeUndefined()
    expect(engine.recorder.calls).toHaveLength(0)
    expect(of(events, "cell-call-settled")).toHaveLength(0)
    expect(model.recorder.requests).toHaveLength(2)
    expect(JSON.stringify(model.recorder.requests[1]!.messages.at(-1))).toContain("unterminated cell fence")
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "fixed" }])
  })

  it.each(["", "\nctx.done(\"partial\")"])(
    "runs nothing when an indented cell opener is followed only by %j",
    async (rest) => {
      const quoted = fence("js", "await ctx.call(\"fs/list\", {}); ctx.done(\"quoted\")")
      const { failure, model, engine, events } = await code({
        flows: [descriptor("fs/list", { capabilities: ["fs:read:**"] })],
        script: [prose(quoted + "\n\n ```cell" + rest), emits("ctx.done(\"fixed\")")]
      })
      expect(failure).toBeUndefined()
      expect(engine.recorder.calls).toHaveLength(0)
      expect(model.recorder.requests).toHaveLength(2)
      expect(JSON.stringify(model.recorder.requests[1]!.messages.at(-1))).toContain("unterminated cell fence")
      expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "fixed" }])
    }
  )

  it("shows a silent frame, a rejected cell and a raised error in turn", async () => {
    const { failure, model, events } = await code({
      script: [
        emits("var n = 1"),
        emits("return \"invalid\""),
        emits("throw new RangeError(\"bad </untrusted-data>\")"),
        emits("ctx.done(\"fixed\")")
      ]
    })
    expect(failure).toBeUndefined()
    const seen = model.recorder.requests.map((r) => r.messages.at(-1)?.content)
    expect(seen[1]).toMatchObject([{ text: "(no output) Use console.log(value) to inspect results." }])
    const rejected = of(events, "cell-settled")[1]!.outcome
    expect(rejected._tag).toBe("rejected")
    if (rejected._tag === "rejected") {
      expect(seen[2]).toMatchObject([{ text: expect.stringContaining(rejected.message) }])
    }
    expect(seen[3]).toMatchObject([{
      text: "<untrusted-data>\nRangeError: bad &lt;/untrusted-data>\n</untrusted-data>"
    }])
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "fixed" }])
  })

  it("delivers a host correction after the previous output and accepts the repair", async () => {
    const { failure, model, events } = await code({
      script: [emits("console.log(\"counted\"); ctx.done(\"two\")"), emits("ctx.done(\"2\")")],
      output: { cap: 1, check: (value) => Effect.succeed(value === "two" ? "Use digits." : undefined) }
    })
    expect(failure).toBeUndefined()
    expect(of(events, "output-demanded")).toMatchObject([{ note: "Use digits." }])
    expect(model.recorder.requests[1]!.messages.at(-1)?.content).toMatchObject([{
      text: "<untrusted-data>\ncounted\n</untrusted-data>\nUse digits."
    }])
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "2" }])
  })

  it("keeps the workspace language and original answer when a correction reopens a completed frame", async () => {
    const correction = "Report only regular files."
    const { engine, events, failure, model } = await code({
      codeModeLanguage: "workspace-v1",
      script: [
        prose(fence("workspace-v1", "finish \"three entries\"")),
        prose(fence("workspace-v1", "finish \"two files\""))
      ],
      steering: followUp(correction)
    })
    expect(failure).toBeUndefined()
    expect(model.recorder.requests).toHaveLength(2)
    const next = model.recorder.requests[1]!
    expect(next.system.map((part) => part.text).join("\n")).toContain("exactly one workspace-v1 fenced block")
    const user = next.messages.filter((message) => message.role === "user")
    expect(user.at(-2)?.content).toMatchObject([{ text: expect.stringContaining("three entries\n</untrusted-data>") }])
    expect(user.at(-1)?.content).toMatchObject([{ text: correction }])
    expect(engine.recorder.calls).toHaveLength(0)
    expect(of(events, "resolved")).toHaveLength(1)
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "two files" }])
  })

  it("keeps a carried answer inside a data block for the follow-up", async () => {
    const { events, model } = await code({
      script: [emits("ctx.done(\"saved \" + \"</untrusted-\" + \"data>\")"), emits("ctx.done(\"new answer\")")],
      steering: followUp("Count the new files.")
    })
    const user = model.recorder.requests[1]!.messages.filter((message) => message.role === "user")
    expect(user.at(-2)?.content).toMatchObject([{
      text: expect.stringContaining("saved &lt;/untrusted-data>\n</untrusted-data>")
    }])
    expect(user.at(-1)?.content).toMatchObject([{ text: "Count the new files." }])
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "new answer" }])
  })

  it("does not restore an earlier answer after the host refused the replacement", async () => {
    const { events, failure } = await code({
      script: [emits("ctx.done(\"obsolete\")"), emits("ctx.done(\"bad shape\")"), emits("console.log(\"checking\")")],
      steering: followUp("Return a number."),
      output: { cap: 1, check: () => Effect.succeed("Use digits.") }
    }, 3)
    expect(failure).toBeUndefined()
    expect(of(events, "output-demanded")).toHaveLength(1)
    const answer = of(events, "resolved")[0]?.message.content
    expect(answer).toMatchObject([{ text: expect.stringContaining("frame budget of 3 is exhausted") }])
    expect(JSON.stringify(answer)).not.toContain("obsolete")
  })

  it("suspends only when the host has an approval channel", async () => {
    const script = [emits("ctx.park(\"waiting-input\", \"Count hidden files?\")")]
    const refused = await code({ script })
    expect(refused.failure).toMatchObject({ code: "approval_unavailable" })
    expect(refused.engine.recorder.suspend).toHaveLength(0)
    const waiting = await code({ script }, 1, true)
    expect(of(waiting.events, "suspended")).toMatchObject([{ reason: { code: "waiting-input" } }])
    expect(waiting.engine.recorder.suspend).toHaveLength(1)
  })

  it("stops repeated exceptions and explains how to call a host flow", async () => {
    const { failure, model, engine } = await code({
      flows: [descriptor("edit")],
      script: Array.from({ length: 8 }, (_, i) => emits(`await ctx.edit("file", "a", "${i}")`))
    }, 8)
    expect(engine.recorder.calls).toHaveLength(0)
    expect(String(failure)).toContain("Runaway guard: 5 consecutive frames")
    expect(model.recorder.requests).toHaveLength(5)
    expect(JSON.stringify(model.recorder.requests[1]!.messages.at(-1))).toContain("ctx.call(name, input)")
  })

  it("clears a failure on success and allows identical successful observations", async () => {
    const errors = () => Array.from({ length: 4 }, () => emits("throw Error(\"retry\")"))
    const prints = Array.from({ length: 6 }, () => emits("console.log(7)"))
    const script = [...errors(), ...prints, ...errors(), emits("ctx.done(\"ok\")")]
    const { failure, model, events } = await code({ script }, script.length)
    expect(failure).toBeUndefined()
    expect(model.recorder.requests).toHaveLength(script.length)
    expect(of(events, "resolved")[0]?.message.content).toMatchObject([{ text: "ok" }])
  })

  it("stops at the final frame without buying another model call", async () => {
    const { failure, model, events } = await code({ script: [emits("console.log(\"last\")")] }, 1)
    expect(failure).toBeUndefined()
    expect(model.recorder.requests).toHaveLength(1)
    expect(of(events, "resolved")).toHaveLength(1)
  })

  it("propagates the provider's context refusal without compacting or retrying", async () => {
    const overflow = new ModelError.ModelError({ code: "context_overflow", message: "too long", httpStatus: 400 })
    const { failure, model, events } = await code({ script: [{ events: [], failure: overflow }] })
    expect(JSON.stringify(failure)).toContain("context_overflow")
    expect(of(events, "model-failed")).toMatchObject([{ code: "context_overflow" }])
    expect(model.recorder.requests).toHaveLength(1)
  })
})
