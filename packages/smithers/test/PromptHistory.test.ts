/** Finding repeated instructions in the prompt history Claude Code and Codex write. */
import { describe, expect, it } from "vitest"
import * as PromptHistory from "../src/internal/PromptHistory.ts"

const day = 86_400_000
const start = Date.UTC(2026, 11, 1, 12)

/** One prompt of Claude Code, in its own conversation on its own day unless told otherwise. */
const claude = (display: string, index: number, extra: object = {}) =>
  JSON.stringify({
    display,
    pastedContents: {},
    timestamp: start + index * day,
    project: "/work",
    sessionId: `c${index}`,
    ...extra
  })
const codex = (text: string, index: number) =>
  JSON.stringify({ session_id: `x${index}`, ts: (start + index * day) / 1000, text })

const find = (...lines: ReadonlyArray<string>) => PromptHistory.repeats(PromptHistory.parse(lines.join("\n"))!)
const said = (...texts: ReadonlyArray<string>) => find(...texts.map((text, index) => claude(text, index)))

describe("reading a history", () => {
  it("reads both agents' lines, numbered by line, from one file", () => {
    expect(PromptHistory.parse(`\n${claude("one", 0)}\n\n${codex("two", 1)}\n`)).toEqual([
      { line: 2, text: "one", at: start, conversation: "c0" },
      { line: 4, text: "two", at: start + day, conversation: "x1" }
    ])
  })

  it.each([
    ["nothing", ""],
    ["a terminal conversation", JSON.stringify({ type: "session", version: 1, id: "a", cwd: "/" })],
    ["text", "not json"],
    ["a time no date can hold", JSON.stringify({ display: "a", timestamp: 1e300 })]
  ])("does not take %s for a history", (_name, text) => {
    expect(PromptHistory.parse(text)).toBeUndefined()
  })

  it("leaves out later lines it cannot read, such as one being written", () => {
    expect(
      PromptHistory.parse(`${claude("one", 0)}\n{"display":7}\n${claude("two", 1)}\n{"disp`)?.map(({ line }) => line)
    )
      .toEqual([1, 3])
  })

  it("counts one folder on one day as a conversation when an older version named none", () => {
    const old = (project: string | undefined, index: number) =>
      claude("run every test", index, { project, sessionId: undefined })
    expect(
      PromptHistory.parse([old("/a", 0), old("/a", 0), old("/b", 0), old(undefined, 1)].join("\n"))
        ?.map(({ conversation }) => conversation)
    ).toEqual(["/a 2026-12-01", "/a 2026-12-01", "/b 2026-12-01", " 2026-12-02"])
  })
})

describe("finding repeats", () => {
  it("joins an instruction whatever its case, spacing and closing punctuation, as it was first said", () => {
    expect(find(
      claude("Run every test.", 0),
      claude("run  every\ntest", 1),
      claude("run every test", 1),
      codex("Run every test!", 2)
    )).toEqual([{
      line: 1,
      text: "Run every test.",
      repeat: { uses: 4, conversations: 3, days: 3, lastUsed: "2026-12-03" }
    }])
  })

  it.each<[string, ReadonlyArray<string>]>([
    ["two conversations", [claude("run every test", 0), claude("run every test", 1)]],
    ["one conversation", [0, 1, 2].map((index) => claude("run every test", index, { sessionId: "same" }))],
    ["one day", [0, 1, 2, 3].map((index) => claude("run every test", index, { timestamp: start }))],
    ["a two-word reply", [0, 1, 2].map((index) => claude("keep going", index))],
    ["a slash command", [0, 1, 2].map((index) => claude("/review the last change", index))],
    ["a shell line", [0, 1, 2].map((index) => claude("!git status --short now", index))],
    [
      "a prompt whose pasted text is missing",
      [0, 1, 2].map((index) => claude("fix this [Pasted text #1 +3 lines]", index))
    ],
    ["a very long prompt", [0, 1, 2].map((index) => claude(`check it ${"x".repeat(4000)}`, index))]
  ])("does not offer %s", (_name, lines) => {
    expect(find(...lines)).toEqual([])
  })

  it("offers the one word that keeps changing, and the last other word used", () => {
    expect(said(
      "Fix the bug in `src/cart.ts`.",
      "fix the bug in src/price.ts",
      "Fix the bug in src/tax.ts"
    )).toEqual([{
      line: 1,
      text: "Fix the bug in `src/cart.ts`.",
      repeat: { uses: 3, conversations: 3, days: 3, lastUsed: "2026-12-03" },
      varies: { vary: "src/cart.ts", example: "src/tax.ts" }
    }])
  })

  it("goes by time, not by line, when several histories are joined", () => {
    expect(find(
      claude("open the cart file", 2),
      claude("open the tax file", 5),
      codex("open the price file", 1)
    )).toMatchObject([{ repeat: { lastUsed: "2026-12-06" }, varies: { vary: "cart", example: "tax" } }])
  })

  it("keeps a word most conversations share in the instruction", () => {
    const found = said("push it to main", "push it to main", "push it to main", "push it to next", "push it to beta")
    expect(found).toMatchObject([{ text: "push it to main", repeat: { conversations: 3 } }])
    expect(found[0]).not.toHaveProperty("varies")
  })

  it.each<[string, ReadonlyArray<string>]>([
    ["is also part of another word", ["cat the category list", "dog the category list", "cow the category list"]],
    ["is one letter", ["take step a now", "take step b now", "take step c now"]],
    ["has no other name", ["show me the plan", "show me the map", "show me the ???"]],
    ["is inside the other word", ["open src/a.ts for me", "open src/b.ts for me", "open lib/src/a.ts for me"]]
  ])("leaves the changing word to the person when it %s", (_name, texts) => {
    const [found] = said(...texts)
    expect(found?.text).toBe(texts[0])
    expect(found).not.toHaveProperty("varies")
  })

  it("does not look for a changing word in long text", () => {
    const long = (word: string) => `${word} the plan ${"again ".repeat(80)}`
    expect(said(long("read"), long("check"), long("write"))).toEqual([])
  })

  it("counts each prompt once, for the instruction with the most conversations", () => {
    // `open the … file` takes four of these, so `open the cart …` keeps two, too few to be a repeat.
    expect(
      said(
        "open the cart file",
        "open the price file",
        "open the tax file",
        "open the ship file",
        "open the cart page",
        "open the cart view"
      ).map(({ repeat, text }) => [text, repeat.conversations])
    ).toEqual([["open the cart file", 4]])
  })

  it("can regroup under an earlier line when a later prompt makes a word keep changing", () => {
    const before = ["open the cart page", "open the cart page", ...Array<string>(3).fill("open the tax page")]
    expect(said(...before)).toMatchObject([{ line: 3, text: "open the tax page" }])
    expect(said(...before, "open the ship page")).toMatchObject([{
      line: 1,
      varies: { vary: "cart", example: "ship" }
    }])
  })

  it("lists the most repeated first, then the most used", () => {
    expect(
      find(
        ...[0, 1, 2].map((index) => claude("write the changelog", index)),
        ...[0, 1, 2, 2].map((index) => claude("summarize the review", index)),
        ...[0, 1, 2, 3].map((index) => claude("run every test", index))
      ).map(({ text }) => text)
    ).toEqual(["run every test", "summarize the review", "write the changelog"])
  })
})
