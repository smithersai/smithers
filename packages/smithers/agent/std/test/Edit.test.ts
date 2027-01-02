import { Cause, Effect, Exit, FileSystem, Layer, Option, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Edit from "../src/Edit.ts"
import * as Read from "../src/Read.ts"
import { fileInfo, layer } from "./TestLayers.ts"

const execute = <A, E>(effect: Effect.Effect<A, E, never>) => Effect.runPromise(effect)

/** Applies one edit and returns the file as the same host then reads it. */
const editThenRead = (
  files: Readonly<Record<string, string>>,
  input: Parameters<typeof Edit.run>[0]
) =>
  execute(Effect.provide(
    Effect.gen(function*() {
      const result = yield* Edit.run(input)
      const fileSystem = yield* FileSystem.FileSystem
      const content = yield* fileSystem.readFileString(input.path)
      return { result, content }
    }),
    layer({ files })
  ))

const refusal = (
  files: Readonly<Record<string, string>>,
  input: Parameters<typeof Edit.run>[0]
) =>
  execute(Effect.provide(
    Effect.gen(function*() {
      const exit = yield* Effect.exit(Edit.run(input))
      const fileSystem = yield* FileSystem.FileSystem
      const content = yield* fileSystem.readFileString(input.path)
      const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none()
      return { content, failure: Option.getOrUndefined(failure) }
    }),
    layer({ files })
  ))

describe("Edit anchoring", () => {
  it.each(["oldString", "expect"] as const)(
    "accepts a CRLF read page as %s and preserves its bytes",
    async (anchor) => {
      const content = await execute(Effect.provide(
        Effect.gen(function*() {
          const page = yield* Read.run({ path: "/crlf.txt", offset: 2, limit: 2 })
          yield* Edit.run({
            path: "/crlf.txt",
            ...(anchor === "oldString"
              ? { oldString: page.content }
              : { startLine: page.startLine, endLine: page.endLine, expect: page.content }),
            newString: page.content.replace("two", "TWO")
          })
          const fileSystem = yield* FileSystem.FileSystem
          return yield* fileSystem.readFileString("/crlf.txt")
        }),
        layer({ files: { "/crlf.txt": "one\r\ntwo\r\nthree\r\nfour\r\n" } })
      ))
      expect(content).toBe("one\r\nTWO\r\nthree\r\nfour\r\n")
    }
  )

  it("splices a raw CRLF line replacement without expect", async () => {
    const { content } = await editThenRead(
      { "/crlf.txt": "one\r\ntwo\r\nthree\r\n" },
      { path: "/crlf.txt", startLine: 2, endLine: 2, newString: "TWO\r" }
    )
    expect(content).toBe("one\r\nTWO\r\nthree\r\n")
  })

  it("replaces a byte-exact block and returns the applied hunk", async () => {
    const { content, result } = await editThenRead(
      { "/a.py": "def add(a, b):\n    return a - b\n" },
      { path: "/a.py", oldString: "return a - b", newString: "return a + b" }
    )
    expect(result).toMatchObject({ replacements: 1, startLine: 1, endLine: 2 })
    expect(result.hunk).toBe("def add(a, b):\n    return a + b")
    expect(content).toBe("def add(a, b):\n    return a + b\n")
  })

  it("refuses a block whose file copy differs, and quotes the file's own bytes", async () => {
    // The tolerant cascade used to relocate this edit silently. A whitespace
    // difference the caller cannot see is a file the caller has not read.
    const { content, failure } = await refusal(
      { "/c.py": "value = 1  \nother = 2\n" },
      { path: "/c.py", oldString: "value = 1\nother = 2", newString: "value = 3" }
    )
    expect(failure).toMatchObject({ code: "no_match", path: "/c.py" })
    expect(failure?.message).toContain("Lines 1-2 actually hold this")
    expect(failure?.message).toContain("value = 1  ")
    expect(content).toBe("value = 1  \nother = 2\n")
  })

  it("refuses an indentation-collapsed anchor rather than dedenting a guard", async () => {
    const { failure } = await refusal(
      { "/b.py": "result  =  compute( a ,  b )\n" },
      { path: "/b.py", oldString: "result = compute( a , b )", newString: "result = compute(a, b)" }
    )
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).toContain("result  =  compute( a ,  b )")
  })

  it("leads with the escaped indents when a long block differs only in indentation", async () => {
    const fields = Array.from({ length: 10 }, (_, index) => `\t\tfield${index}: ${"x".repeat(80)},\n`).join("")
    const block = "\tObject.defineProperty(target, key, {\n" + fields + "\t})"
    const file = "start()\n" + block + "\nend()\n"
    const { content, failure } = await refusal(
      { "/f.js": file },
      { path: "/f.js", oldString: "\t" + block, newString: "x" }
    )
    const visible = failure?.message.slice(0, 512)
    expect(failure?.code).toBe("no_match")
    expect(visible).toContain(
      "Indentation first differs at line 2: the file has \"\\t\" (length 1), oldString has \"\\t\\t\" (length 2)."
    )
    expect(visible).toContain("copied from the current text, and newString to something different.")
    expect(failure?.message).toContain("Lines 1-14 actually hold this, raw:\nstart()\n" + block + "\nend()")
    expect(content).toBe(file)
  })

  it.each([
    {
      name: "a single line",
      file: "a()\n  b()\nc()\n",
      oldString: "    b()",
      hint: "at line 2: the file has \"  \" (length 2), oldString has \"    \" (length 4)."
    },
    {
      name: "a CRLF block",
      file: "a()\r\n\tb()\r\n\tc()\r\n",
      oldString: "\t\tb()\r\n\tc()\r",
      hint: "at line 2: the file has \"\\t\" (length 1), oldString has \"\\t\\t\" (length 2)."
    },
    {
      name: "a later line when the anchor starts inside its first line",
      file: "\ta()\n\tb()\n",
      oldString: "a()\n\t\tb()",
      hint: "at line 2: the file has \"\\t\" (length 1), oldString has \"\\t\\t\" (length 2)."
    },
    {
      name: "a very long indent",
      file: " ".repeat(600) + "b()\n",
      oldString: "\t".repeat(600) + "b()",
      hint: `at line 1: the file has "${" ".repeat(40)}"... (length 600), oldString has "${
        "\\t".repeat(40)
      }"... (length 600).`
    }
  ])("names the indentation difference in $name without writing", async ({ file, oldString, hint }) => {
    const { content, failure } = await refusal({ "/f": file }, { path: "/f", oldString, newString: "x" })
    const visible = failure?.message.slice(0, 512)
    expect(failure?.code).toBe("no_match")
    expect(visible).toContain("Indentation first differs " + hint)
    expect(visible).toContain("newString to something different.")
    expect(content).toBe(file)
  })

  it.each([
    { name: "duplicate lines", file: "\tx()\n\tx()\n", oldString: "\t\tx()" },
    { name: "overlapping blocks", file: "\ta\n\ta\n\ta\n", oldString: "\t\ta\n\ta" },
    { name: "part of a line", file: "\tprefix value\n", oldString: "\t\tvalue" },
    { name: "different line endings", file: "\ta()\r\n\tb()\r\n", oldString: "\t\ta()\n\tb()" },
    { name: "trailing whitespace", file: "a() \nb()\n", oldString: "a()\nb()" },
    { name: "inner whitespace", file: "\ta  = 1\n", oldString: "\t\ta = 1" },
    { name: "a blank anchor", file: "a\n\nb\n", oldString: "\t\t" },
    { name: "a missing final newline", file: "\ta()", oldString: "\ta()\n" }
  ])("does not blame indentation for $name", async ({ file, oldString }) => {
    const { content, failure } = await refusal({ "/f": file }, { path: "/f", oldString, newString: "x" })
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).not.toContain("Indentation")
    expect(content).toBe(file)
  })

  it("shows a later matching line when the first one is stale, without applying the edit", async () => {
    const original = "}\n\n// another block\n\ncheck()\n  if (enabled) {\n    start()\n  }\n"
    const { content, failure } = await refusal(
      { "/task.js": original },
      { path: "/task.js", oldString: "} else {\n  stop()\n}\n\nif (enabled) {", newString: "start()" }
    )
    expect(content).toBe(original)
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).toContain("  if (enabled) {\n    start()")
    expect(failure?.message).not.toContain("wrong file")
  })

  it("says the file is the wrong one when no line of the anchor occurs in it", async () => {
    const { failure } = await refusal(
      { "/d.py": "before = 0\n" },
      { path: "/d.py", oldString: "def target():\n    return 9", newString: "x" }
    )
    expect(failure?.message).toContain("this is the wrong file")
  })

  it("names every line an ambiguous anchor sits on", async () => {
    const { failure } = await refusal(
      { "/e.py": "x = 1\ny = 0\nx = 1\n" },
      { path: "/e.py", oldString: "x = 1", newString: "x = 2" }
    )
    expect(failure?.code).toBe("invalid_input")
    expect(failure?.message).toContain("occurs 2 times")
    expect(failure?.message).toContain("lines 1, 3")
  })

  it("replaces every occurrence when the caller asks for it", async () => {
    const { content, result } = await editThenRead(
      { "/e.py": "x = 1\nx = 1\n" },
      { path: "/e.py", oldString: "x = 1", newString: "x = 2", replaceAll: true }
    )
    expect(result.replacements).toBe(2)
    expect(content).toBe("x = 2\nx = 2\n")
  })

  it("replaces more matches than a function call can take as arguments", async () => {
    const count = 150_000
    const { content, result } = await editThenRead(
      { "/many": "before\n" + "ab".repeat(count) + "\nafter\n" },
      { path: "/many", oldString: "ab", newString: "x", replaceAll: true }
    )
    expect(result.replacements).toBe(count)
    expect(content).toBe("before\n" + "x".repeat(count) + "\nafter\n")
    expect(result.startLine).toBe(1)
    expect(result.endLine).toBe(3)
  })

  it("keeps replacement metacharacters literal and returns the first changed hunk", async () => {
    const { content, result } = await editThenRead(
      { "/f": "a\nb\nc\nxx\nd\ne\nf\nxx\n" },
      { path: "/f", oldString: "xx", newString: "$&\n$$", replaceAll: true }
    )
    expect(content).toBe("a\nb\nc\n$&\n$$\nd\ne\nf\n$&\n$$\n")
    expect(result).toMatchObject({ replacements: 2, startLine: 2, endLine: 7, hunk: "b\nc\n$&\n$$\nd\ne" })
  })

  // A self-overlapping anchor is the case that separates "find every occurrence"
  // from "find every occurrence a replacement can consume". Scanning forward one
  // character at a time reports "aa" twice in "aaa", and splicing both spans
  // writes the replacement twice over bytes only one of them owns.
  it("counts a self-overlapping anchor the way a replacement consumes it", async () => {
    const { content, result } = await editThenRead(
      { "/o.txt": "aaa" },
      { path: "/o.txt", oldString: "aa", newString: "b", replaceAll: true }
    )
    expect(result.replacements).toBe(1)
    expect(content).toBe("ba")
  })

  it("collapses a run of repeated blank lines without doubling the replacement", async () => {
    const { content, result } = await editThenRead(
      { "/o.py": "a\n\n\n\n\nb\n" },
      { path: "/o.py", oldString: "\n\n", newString: "\n", replaceAll: true }
    )
    expect(result.replacements).toBe(2)
    expect(content).toBe("a\n\n\nb\n")
  })

  it("rewrites a separator run byte-exactly", async () => {
    const { content, result } = await editThenRead(
      { "/o.md": "====" },
      { path: "/o.md", oldString: "==", newString: "-", replaceAll: true }
    )
    expect(result.replacements).toBe(2)
    expect(content).toBe("--")
  })

  it("does not call a singly-occurring overlapping anchor ambiguous", async () => {
    const { content, result } = await editThenRead(
      { "/o2.txt": "aab" },
      { path: "/o2.txt", oldString: "aa", newString: "c" }
    )
    expect(result.replacements).toBe(1)
    expect(content).toBe("cb")
  })

  it.each(
    [
      ["aaa", "aa", undefined, "1 and 1"],
      ["aaa", "aa", false, "1 and 1"],
      ["a\n\n\nb\n", "\n\n", undefined, "1 and 2"]
    ] as const
  )("refuses overlapping matches in %j of %j with replaceAll=%s", async (file, oldString, replaceAll, lines) => {
    const { content, failure } = await refusal(
      { "/o.txt": file },
      { path: "/o.txt", oldString, newString: "b", ...(replaceAll === undefined ? {} : { replaceAll }) }
    )
    expect(failure).toMatchObject({ code: "invalid_input", path: "/o.txt" })
    expect(failure?.message).toContain(`overlapping text in /o.txt, first on lines ${lines};`)
    expect(content).toBe(file)
  })

  it("anchors on the line range of a prior hit", async () => {
    const { content, result } = await editThenRead(
      { "/f.py": "one\ntwo\nthree\n" },
      { path: "/f.py", startLine: 2, endLine: 2, expect: "two", newString: "TWO" }
    )
    expect(result).toMatchObject({ replacements: 1 })
    expect(content).toBe("one\nTWO\nthree\n")
  })

  it("edits line 1 and the real last line of a trailing-newline file", async () => {
    const first = await editThenRead(
      { "/lines.txt": "first\nlast\n" },
      { path: "/lines.txt", startLine: 1, endLine: 1, newString: "FIRST" }
    )
    const last = await editThenRead(
      { "/lines.txt": "first\nlast\n" },
      { path: "/lines.txt", startLine: 2, endLine: 2, newString: "LAST" }
    )
    expect(first.content).toBe("FIRST\nlast\n")
    expect(last.content).toBe("first\nLAST\n")
  })

  it("uses the same trailing-newline line count as grep", async () => {
    const { content, failure } = await refusal(
      { "/lines.txt": "first\nlast\n" },
      { path: "/lines.txt", startLine: 3, endLine: 3, newString: "phantom" }
    )
    expect(failure).toMatchObject({ code: "offset_out_of_range", path: "/lines.txt" })
    expect(failure?.message).toContain("2 lines")
    expect(content).toBe("first\nlast\n")
  })

  it("refuses a line range whose contents moved, and shows what is there now", async () => {
    const { content, failure } = await refusal(
      { "/g.py": "one\ntwo\nthree\n" },
      { path: "/g.py", startLine: 2, endLine: 2, expect: "TWO", newString: "x" }
    )
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).toContain("do not hold expect")
    expect(failure?.message).not.toContain("Line counts")
    expect(failure?.message).toContain("two")
    expect(content).toBe("one\ntwo\nthree\n")
  })

  it.each(
    [
      ["one", 2, "expect 1, range 2"],
      ["one\ntwo", 1, "expect 2, range 1"],
      ["one\r\ntwo\r", 1, "expect 2, range 1"],
      ["one\n", 1, "expect 2, range 1"],
      ["\n", 1, "expect 2, range 1"]
    ] as const
  )("reports different line counts for %j without writing", async (guard, count, counts) => {
    const file = "start\ncurrent\nlast\n"
    const { content, failure } = await refusal(
      { "/f": file },
      { path: "/f", startLine: 2, endLine: 1 + count, expect: guard, newString: "wrong" }
    )
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).toContain(counts)
    expect(failure?.message).toContain("current")
    expect(content).toBe(file)
  })

  it.each(
    [
      ["header\n\nif (enabled) {\n  send()\n}\n", "if (enabled) {\n  send()\n}", 1, 3, "3-5"],
      ["first\r\nsecond\r\n", "first\r", 2, 2, "1-1"],
      ["one\ntwo\nthree", "three", 1, 1, "3-3"]
    ] as const
  )(
    "locates a unique exact guard without applying the stale edit in %j",
    async (file, guard, startLine, endLine, range) => {
      const { content, failure } = await refusal(
        { "/f": file },
        { path: "/f", startLine, endLine, expect: guard, newString: "wrong" }
      )
      expect(failure?.code).toBe("no_match")
      expect(failure?.message).toContain("expect matches lines " + range)
      expect(content).toBe(file)
    }
  )

  it.each(
    [
      ["header\nsame\nsame\n", "same"],
      ["header\na\na\na\n", "a\na"],
      ["header\nprefix value\n", "value"],
      ["header\nvalue suffix\n", "value"],
      ["header\n", "header\n"],
      ["header\n\n", ""]
    ] as const
  )("never suggests ambiguous, partial or empty guard text in %j", async (file, guard) => {
    const { content, failure } = await refusal(
      { "/f": file },
      { path: "/f", startLine: 1, endLine: 1, expect: guard, newString: "wrong" }
    )
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).not.toContain("expect matches lines")
    expect(failure?.message).not.toContain("it moved")
    expect(content).toBe(file)
  })

  it.each(
    [
      ["one\ntwo\n", { oldString: "two", newString: "two" }],
      ["two\ntwo\n", { oldString: "two", newString: "two", replaceAll: true }],
      ["one\ntwo\n", { oldString: "absent", newString: "absent" }],
      ["one\ntwo\n", { startLine: 2, endLine: 2, expect: "two", newString: "two" }],
      ["one\ntwo\n", { startLine: 2, endLine: 2, newString: "two" }],
      ["one\r\ntwo\r\n", { startLine: 2, endLine: 2, newString: "two" }],
      ["one\r\ntwo\r\n", { startLine: 2, endLine: 2, expect: "two\r", newString: "two" }]
    ] as const
  )("refuses an edit of %j that changes nothing before writing: %j", async (file, edit) => {
    let writes = 0
    const host = Layer.succeed(FileSystem.FileSystem)(FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      makeDirectory: () => Effect.void,
      rename: () => Effect.void,
      remove: () => Effect.void,
      chmod: () => Effect.void,
      stat: () => Effect.succeed(fileInfo({ mode: 0o100644 })),
      readFile: () => Effect.succeed(new TextEncoder().encode(file)),
      readFileString: () => Effect.succeed(file),
      writeFileString: () =>
        Effect.sync(() => {
          writes++
        })
    }))
    const exit = await execute(Effect.provide(Effect.exit(Edit.run({ path: "/f", ...edit })), host))
    const failure = Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined
    expect(failure).toMatchObject({ code: "invalid_input", path: "/f" })
    expect(failure?.message).toContain("newString must differ")
    expect(writes).toBe(0)
  })

  it.each(
    [
      { oldString: "value = 1\nother = 2", newString: "x" },
      { startLine: 1, endLine: 1, expect: "value = 1", newString: "x" },
      { startLine: 1, endLine: 2, expect: "value = 1", newString: "x" }
    ] as const
  )("points a mismatch at a literal instead of a line range: %j", async (edit) => {
    const file = "value = 1  \nother = 2\n"
    const { content, failure } = await refusal({ "/f": file }, { path: "/f", ...edit })
    expect(failure?.code).toBe("no_match")
    expect(failure?.message).toContain("Retry without line numbers")
    expect(failure?.message).toContain("shortest unique literal")
    expect(failure?.message).not.toContain("startLine/endLine")
    expect(content).toBe(file)
  })

  it("refuses a line range outside the file", async () => {
    const { failure } = await refusal(
      { "/h.py": "one\n" },
      { path: "/h.py", startLine: 40, endLine: 41, newString: "x" }
    )
    expect(failure?.code).toBe("offset_out_of_range")
  })

  it("refuses an endLine past the real end instead of clamping it", async () => {
    const { content, failure } = await refusal(
      { "/h.py": "one\ntwo\n" },
      { path: "/h.py", startLine: 2, endLine: 9, newString: "x" }
    )
    expect(failure).toMatchObject({ code: "offset_out_of_range", path: "/h.py" })
    expect(failure?.message).toContain("endLine 9")
    expect(failure?.message).toContain("2 lines")
    expect(content).toBe("one\ntwo\n")
  })

  it("explains how to supply an array of lines as one exact guard", () => {
    const decode = Schema.decodeUnknownSync(Edit.Input)
    const lines = ["first", "", "last"]
    const input = { path: "/f", startLine: 1, endLine: 3, newString: "new" }
    expect(() => decode({ ...input, expect: lines })).toThrow("lines.join(\"\\n\")")
    expect(decode({ ...input, expect: lines.join("\n") }).expect).toBe("first\n\nlast")
  })

  it("rejects expect when oldString is the anchor", async () => {
    const { content, failure } = await refusal(
      { "/ignored.py": "old\n" },
      { path: "/ignored.py", oldString: "old", expect: "WRONG", newString: "new" }
    )
    expect(failure).toMatchObject({ code: "invalid_input", path: "/ignored.py" })
    expect(failure?.message).toContain("expect")
    expect(content).toBe("old\n")
  })

  it.each([true, false])("explains how to remove replaceAll=%s from a line edit", async (replaceAll) => {
    const { content, failure } = await refusal(
      { "/ignored.py": "one\ntwo\n" },
      { path: "/ignored.py", startLine: 1, endLine: 1, replaceAll, newString: "ONE" }
    )
    expect(failure).toMatchObject({ code: "invalid_input", path: "/ignored.py" })
    expect(failure?.message).toContain("omit replaceAll even when false")
    expect(content).toBe("one\ntwo\n")
  })

  it("refuses inverted, doubled, and missing anchors", async () => {
    const inverted = await refusal(
      { "/i.py": "one\ntwo\n" },
      { path: "/i.py", startLine: 2, endLine: 1, newString: "x" }
    )
    const both = await refusal(
      { "/i.py": "one\ntwo\n" },
      { path: "/i.py", oldString: "one", startLine: 1, endLine: 1, newString: "x" }
    )
    const half = await refusal(
      { "/i.py": "one\ntwo\n" },
      { path: "/i.py", startLine: 1, newString: "x" }
    )
    const neither = await refusal({ "/i.py": "one\ntwo\n" }, { path: "/i.py", newString: "x" })
    const blank = await refusal({ "/i.py": "one\ntwo\n" }, { path: "/i.py", oldString: "", newString: "x" })
    expect(inverted.failure?.message).toContain("before startLine")
    expect(both.failure?.message).toContain("omit startLine and endLine")
    expect(both.failure?.message).toContain("use expect")
    expect(both.failure?.message).toContain("omit oldString and replaceAll")
    expect(both.content).toBe("one\ntwo\n")
    expect(half.failure?.message).toContain("both startLine and endLine")
    expect(neither.failure?.message).toContain("write flow")
    expect(blank.failure?.message).toContain("must not be empty")
  })

  it("fails with not_found on a file that is not there", async () => {
    const exit = await execute(Effect.provide(
      Effect.exit(Edit.run({ path: "/absent.py", oldString: "a", newString: "b" })),
      layer({ files: {} })
    ))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.code).toBe("not_found")
    }
  })

  it.each([
    { location: "before", bytes: new Uint8Array([0xff, 0x0a, ...new TextEncoder().encode("target\n")]) },
    { location: "after", bytes: new Uint8Array([...new TextEncoder().encode("target\n"), 0xff, 0x0a]) }
  ])("refuses invalid UTF-8 $location the target without changing bytes or mode", async ({ bytes }) => {
    const original = bytes.slice()
    let stored = bytes.slice()
    let mode = 0o100644
    let writes = 0
    const host = Layer.succeed(FileSystem.FileSystem)(FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      makeDirectory: () => Effect.void,
      remove: () => Effect.void,
      stat: () => Effect.succeed(fileInfo({ mode, size: stored.byteLength })),
      readFile: () => Effect.succeed(stored.slice()),
      readFileString: () => Effect.succeed(new TextDecoder().decode(stored)),
      writeFileString: (_path, content) =>
        Effect.sync(() => {
          writes++
          stored = new TextEncoder().encode(content)
          mode = 0o100755
        }),
      chmod: (_path, value) =>
        Effect.sync(() => {
          mode = 0o100000 | value
        })
    }))
    const exit = await execute(Effect.provide(
      Effect.exit(Edit.run({ path: "/invalid.txt", oldString: "target", newString: "changed" })),
      host
    ))
    const failure = Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined
    expect(failure).toMatchObject({ code: "binary_file", path: "/invalid.txt" })
    expect(stored).toEqual(original)
    expect(mode).toBe(0o100644)
    expect(writes).toBe(0)
  })

  it("refuses a NUL-containing file before writing", async () => {
    const original = new Uint8Array([...new TextEncoder().encode("target\n"), 0, 0x0a])
    let stored = original.slice()
    let writes = 0
    const host = Layer.succeed(FileSystem.FileSystem)(FileSystem.makeNoop({
      realPath: (path) => Effect.succeed(path),
      makeDirectory: () => Effect.void,
      remove: () => Effect.void,
      readFile: () => Effect.succeed(stored.slice()),
      readFileString: () => Effect.succeed(new TextDecoder().decode(stored)),
      writeFileString: (_path, content) =>
        Effect.sync(() => {
          writes++
          stored = new TextEncoder().encode(content)
        })
    }))
    const exit = await execute(Effect.provide(
      Effect.exit(Edit.run({ path: "/nul.txt", oldString: "target", newString: "changed" })),
      host
    ))
    const failure = Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined
    expect(failure).toMatchObject({ code: "binary_file", path: "/nul.txt" })
    expect(stored).toEqual(original)
    expect(writes).toBe(0)
  })

  it("puts back permission bits the host's write moved", async () => {
    // Five graded SWE-bench patches shipped spurious 100644 -> 100755 sections
    // around their real edits. A patch is content; mode is not this library's
    // to change.
    const chmods: Array<{ readonly path: string; readonly mode: number }> = []
    let temporary = ""
    let mode = 0o100644
    const host = Layer.succeed(FileSystem.FileSystem)(FileSystem.makeNoop({
      makeDirectory: () => Effect.void,
      realPath: (path) => Effect.succeed(path),
      rename: () => Effect.void,
      remove: () => Effect.void,
      stat: () => Effect.succeed(fileInfo({ mode })),
      readFile: () => Effect.succeed(new TextEncoder().encode("value = 1\n")),
      readFileString: () => Effect.succeed("value = 1\n"),
      writeFileString: (path) =>
        Effect.sync(() => {
          temporary = path
          // A host that writes by replacing the file loses its bits.
          mode = 0o100755
        }),
      chmod: (path, value) =>
        Effect.sync(() => {
          chmods.push({ path, mode: value })
          mode = 0o100000 | value
        })
    }))
    await execute(Effect.provide(
      Edit.run({ path: "/a.py", oldString: "value = 1", newString: "value = 2" }),
      host
    ))
    expect(temporary).toMatch(/^\/\.smithers-.+\.tmp$/)
    expect(chmods).toEqual([{ path: temporary, mode: 0o644 }])
  })

  it("declares compensable hermetic effects and narrows each invocation", () => {
    expect(Edit.effects).toMatchObject({ tier: "compensable", mode: "hermetic" })
    expect(Edit.effectsFor({ path: "/a.py", newString: "x", oldString: "y" }).writes).toEqual(["/a.py"])
  })
})

describe("Edit hunk", () => {
  const before = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join("\n")
  const after = before.replace("line 100\n", "changed\n")

  it.each([
    { name: "oldString", anchor: { oldString: before } },
    { name: "a line range with expect", anchor: { startLine: 1, endLine: 200, expect: before } },
    { name: "a line range without expect", anchor: { startLine: 1, endLine: 200 } }
  ])("returns one changed line when $name covers the whole file", async ({ anchor }) => {
    const { content, result } = await editThenRead(
      { "/f": before + "\n" },
      { path: "/f", ...anchor, newString: after }
    )
    expect(content).toBe(after + "\n")
    expect(result).toMatchObject({
      replacements: 1,
      startLine: 98,
      endLine: 102,
      hunk: "line 98\nline 99\nchanged\nline 101\nline 102"
    })
  })

  const letters = "a\nb\nc\nd\ne\nf\ng\nh\n"

  it.each([
    {
      name: "an inserted line",
      file: letters,
      oldString: letters,
      newString: "a\nb\nc\nd\nNEW\ne\nf\ng\nh\n",
      startLine: 3,
      endLine: 7,
      hunk: "c\nd\nNEW\ne\nf"
    },
    {
      name: "a deleted line",
      file: letters,
      oldString: letters,
      newString: "a\nb\nc\ne\nf\ng\nh\n",
      startLine: 2,
      endLine: 6,
      hunk: "b\nc\ne\nf\ng"
    },
    {
      name: "a line inserted at the start",
      file: letters,
      oldString: letters,
      newString: "NEW\n" + letters,
      startLine: 1,
      endLine: 4,
      hunk: "NEW\na\nb\nc"
    },
    {
      name: "a line deleted at the start",
      file: letters,
      oldString: letters,
      newString: "b\nc\nd\ne\nf\ng\nh\n",
      startLine: 1,
      endLine: 3,
      hunk: "b\nc\nd"
    },
    {
      name: "a line appended at the end",
      file: letters,
      oldString: letters,
      newString: letters + "NEW\n",
      startLine: 7,
      endLine: 9,
      hunk: "g\nh\nNEW"
    },
    {
      name: "a line deleted at the end",
      file: letters,
      oldString: letters,
      newString: "a\nb\nc\nd\ne\nf\ng\n",
      startLine: 6,
      endLine: 7,
      hunk: "f\ng"
    },
    {
      name: "a line added to a run of equal lines",
      file: "x\n".repeat(8),
      oldString: "x\n".repeat(8),
      newString: "x\n".repeat(9),
      startLine: 7,
      endLine: 9,
      hunk: "x\nx\nx"
    },
    {
      name: "everything between two separate changes",
      file: letters,
      oldString: letters,
      newString: "a\nB\nc\nd\ne\nf\nG\nh\n",
      startLine: 1,
      endLine: 8,
      hunk: "a\nB\nc\nd\ne\nf\nG\nh"
    },
    {
      name: "every line of a full rewrite",
      file: letters,
      oldString: letters,
      newString: "1\n2\n3\n4\n5\n6\n7\n8\n",
      startLine: 1,
      endLine: 8,
      hunk: "1\n2\n3\n4\n5\n6\n7\n8"
    },
    {
      name: "a change inside a span that starts and ends mid-line",
      file: "one\nlet x = a\nb\nc\nd\ne\nf()\ng\n",
      oldString: "x = a\nb\nc\nd\ne\nf",
      newString: "x = a\nb\nC\nd\ne\nf",
      startLine: 2,
      endLine: 6,
      hunk: "let x = a\nb\nC\nd\ne"
    },
    {
      name: "a change on the partial first line of a span",
      file: "one\nlet x = a\nb\nc\nd\ne\nf()\ng\n",
      oldString: "x = a\nb\nc\nd\ne\nf",
      newString: "x = A\nb\nc\nd\ne\nf",
      startLine: 1,
      endLine: 4,
      hunk: "one\nlet x = A\nb\nc"
    },
    {
      name: "a changed CRLF line",
      file: "a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\n",
      oldString: "a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\n",
      newString: "a\r\nb\r\nc\r\nD\r\ne\r\nf\r\ng\r\n",
      startLine: 2,
      endLine: 6,
      hunk: "b\r\nc\r\nD\r\ne\r\nf\r"
    },
    {
      name: "an emoji that shares half its code units with the old one",
      file: "a\nb\nc\n😀\ne\nf\ng\n",
      oldString: "a\nb\nc\n😀\ne\nf\ng\n",
      newString: "a\nb\nc\n😁\ne\nf\ng\n",
      startLine: 2,
      endLine: 6,
      hunk: "b\nc\n😁\ne\nf"
    }
  ])("shows $name", async ({ file, oldString, newString, startLine, endLine, hunk }) => {
    const { content, result } = await editThenRead({ "/f": file }, { path: "/f", oldString, newString })
    expect(content).toBe(file.replace(oldString, () => newString))
    expect(result).toMatchObject({ replacements: 1, startLine, endLine, hunk })
  })

  it("compares a CRLF line range after its carriage returns are restored", async () => {
    const { content, result } = await editThenRead(
      { "/f": "a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\n" },
      { path: "/f", startLine: 1, endLine: 7, newString: "a\nb\nc\nD\ne\nf\ng" }
    )
    expect(content).toBe("a\r\nb\r\nc\r\nD\r\ne\r\nf\r\ng\r\n")
    expect(result).toMatchObject({ startLine: 2, endLine: 6, hunk: "b\r\nc\r\nD\r\ne\r\nf\r" })
  })

  it("shows the change in the first occurrence when replaceAll spans many lines", async () => {
    const block = "a\nb\nc\nd\ne\nf\n"
    const changed = "a\nb\nc\nD\ne\nf\n"
    const { content, result } = await editThenRead(
      { "/f": block + block },
      { path: "/f", oldString: block, newString: changed, replaceAll: true }
    )
    expect(content).toBe(changed + changed)
    expect(result).toMatchObject({ replacements: 2, startLine: 2, endLine: 6, hunk: "b\nc\nD\ne\nf" })
  })
})
