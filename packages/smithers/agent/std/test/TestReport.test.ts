import { describe, expect, it } from "vitest"
import * as TestReport from "../src/internal/TestReport.ts"

describe("TestReport", () => {
  it("reads pytest's short summary and tally", () => {
    const output = [
      "============================= test session starts ==============================",
      "collected 43 items",
      "",
      "tests/test_widen.py::test_widens PASSED                                  [ 50%]",
      "tests/test_widen.py::test_narrows FAILED                                 [100%]",
      "",
      "=========================== short test summary info ============================",
      "FAILED tests/test_widen.py::test_narrows - AssertionError: 3 != 4",
      "ERROR tests/test_other.py::test_imports",
      "==================== 1 failed, 1 error, 41 passed in 1.20s ====================="
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 41,
      failed: ["tests/test_widen.py::test_narrows", "tests/test_other.py::test_imports"],
      reportedFailed: 2,
      parsed: true
    })
  })

  it("does not read captured-log ERROR records as failed pytest ids", () => {
    const output = [
      "tests/test_a.py::test_x FAILED",
      "tests/test_a.py::test_y PASSED",
      "=================================== FAILURES ===================================",
      "------------------------------ Captured log call -------------------------------",
      "ERROR    django.request:log.py:224 Internal Server Error: /x",
      "=========================== short test summary info ============================",
      "FAILED tests/test_a.py::test_x - AssertionError",
      "========================= 1 failed, 1 passed in 0.12s =========================="
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 1,
      failed: ["tests/test_a.py::test_x"],
      reportedFailed: 1,
      parsed: true
    })
  })

  it("reads a pytest report on stdout when stderr also has text", () => {
    const stdout = [
      "FAILED tests/test_a.py::test_x - AssertionError",
      "========================= 1 failed, 1 passed in 0.12s =========================="
    ].join("\n")
    const report = {
      passed: 1,
      failed: ["tests/test_a.py::test_x"],
      reportedFailed: 1,
      parsed: true
    }
    expect(TestReport.read({ stdout, stderr: "make: *** [Makefile:3: test] Error 1\n" })).toMatchObject(report)
    expect(TestReport.read({ stdout, stderr: "" })).toMatchObject(report)
  })

  it("reads a unittest report on stderr when stdout has test prints", () => {
    const stderr = "FAIL: test_x (tests.Case.test_x)\nRan 2 tests in 0.001s\nFAILED (failures=1)\n"
    const report = { passed: 1, failed: ["tests.Case.test_x"], reportedFailed: 1, parsed: true }
    expect(TestReport.read({ stdout: "debug: 1 passed\n", stderr })).toMatchObject(report)
    expect(TestReport.read({ stdout: "", stderr })).toMatchObject(report)
  })

  it("joins incomplete streams and rejects competing complete reports", () => {
    expect(TestReport.read({ stdout: "tests/test_a.py::test_x FAILED", stderr: "1 failed in 0.1s" })).toMatchObject({
      passed: 0,
      failed: ["tests/test_a.py::test_x"],
      reportedFailed: 1,
      parsed: true
    })
    expect(TestReport.read({ stdout: "1..1\nok 1 - a", stderr: "Ran 0 tests in 0.001s\nOK" })).toEqual({
      passed: 0,
      failed: [],
      reportedFailed: undefined,
      parsed: false
    })
    const repeated = "tests/test_a.py::test_x PASSED\n1 passed in 0.1s"
    expect(TestReport.read({ stdout: repeated, stderr: repeated }).parsed).toBe(false)
  })

  it("keeps observed pytest outcomes but rejects a verbose capture without a tally", () => {
    const output = [
      "tests/test_a.py::test_one PASSED",
      "tests/test_a.py::test_two PASSED",
      "tests/test_a.py::test_three FAILED"
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 2,
      failed: ["tests/test_a.py::test_three"],
      reportedFailed: undefined,
      parsed: false
    })
  })

  it("suppresses attribution between unrelated verbose-only pytest tails", () => {
    const base = TestReport.parse("test_a.py::test_x FAILED\n")
    const current = TestReport.parse("test_a.py::test_y PASSED\n")

    expect(TestReport.attribute(current, base)).toBeUndefined()
  })

  it("attributes complete pytest captures whose tallies agree with their ids", () => {
    const base = TestReport.parse([
      "test_a.py::test_x FAILED",
      "FAILED test_a.py::test_x - AssertionError",
      "========================= 1 failed in 0.10s ========================="
    ].join("\n"))
    const current = TestReport.parse([
      "test_a.py::test_x PASSED",
      "========================= 1 passed in 0.10s ========================="
    ].join("\n"))

    expect(base.parsed).toBe(true)
    expect(current.parsed).toBe(true)
    expect(TestReport.attribute(current, base)).toEqual({
      introduced: [],
      preexisting: [],
      fixed: ["test_a.py::test_x"]
    })
  })

  it("reads unittest, whose ids are the other way round", () => {
    const output = [
      "test_widens (tests.test_widen.WidenTests) ... ok",
      "test_narrows (tests.test_widen.WidenTests) ... FAIL",
      "======================================================================",
      "FAIL: test_narrows (tests.test_widen.WidenTests)",
      "----------------------------------------------------------------------",
      "Ran 2 tests in 0.003s",
      "",
      "FAILED (failures=1)"
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 1,
      failed: ["tests.test_widen.WidenTests.test_narrows"],
      reportedFailed: 1,
      parsed: true
    })
  })

  it.each([
    {
      name: "Python 3.11 failure ids",
      output: "FAIL: test_x (tests.Case.test_x)\nRan 2 tests in 0.001s\nFAILED (failures=1)",
      expected: { passed: 1, failed: ["tests.Case.test_x"], reportedFailed: 1, parsed: true }
    },
    {
      name: "unittest skips only",
      output: "Ran 2 tests in 0.001s\nOK (skipped=2)",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "unittest pass, skip and failure",
      output: "FAIL: test_x (tests.Case.test_x)\nRan 3 tests in 0.001s\nFAILED (failures=1, skipped=1)",
      expected: { passed: 1, failed: ["tests.Case.test_x"], reportedFailed: 1, parsed: true }
    },
    {
      name: "unittest expected failure",
      output: "Ran 1 test in 0.001s\nOK (expected failures=1)",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "unittest failure and expected failure",
      output: "FAIL: test_x (tests.Case.test_x)\nRan 3 tests in 0.001s\nFAILED (failures=1, expected failures=1)",
      expected: { passed: 1, failed: ["tests.Case.test_x"], reportedFailed: 1, parsed: true }
    },
    {
      name: "unittest unexpected success",
      output: "UNEXPECTED SUCCESS: test_x (tests.Case.test_x)\nRan 1 test in 0.001s\nFAILED (unexpected successes=1)",
      expected: { passed: 0, failed: ["tests.Case.test_x"], reportedFailed: 1, parsed: true }
    },
    {
      name: "unittest unexpected success without an id",
      output: "Ran 1 test in 0.001s\nFAILED (unexpected successes=1)",
      expected: { passed: 0, failed: [], reportedFailed: 1, parsed: false }
    },
    {
      name: "unittest unrecognised outcome",
      output: "Ran 1 test in 0.001s\nOK (custom=1)",
      expected: { passed: 0, failed: [], reportedFailed: undefined, parsed: false }
    },
    {
      name: "TAP skip only",
      output: "1..1\nok 1 - unavailable # SKIP missing dependency",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "TAP pass, skip and failure",
      output: "1..3\nok 1 - works\nok 2 - unavailable # skip missing dependency\nnot ok 3 - broken",
      expected: { passed: 1, failed: ["broken"], reportedFailed: 1, parsed: true }
    },
    {
      name: "TAP TODO failure",
      output: "1..1\nnot ok 1 - future behavior # TODO implement",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "TAP TODO success",
      output: "1..1\nok 1 - future behavior # todo implemented",
      expected: { passed: 1, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "TAP skipped failure",
      output: "1..1\nnot ok 1 - unavailable # SkIp missing dependency",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: true }
    },
    {
      name: "TAP unnamed failure",
      output: "1..1\nnot ok 1",
      expected: { passed: 0, failed: [], reportedFailed: 1, parsed: false }
    },
    {
      name: "TAP duplicate failure descriptions",
      output: "1..2\nnot ok 1 - broken\nnot ok 2 - broken",
      expected: { passed: 0, failed: ["broken (test 1)", "broken (test 2)"], reportedFailed: 2, parsed: false }
    },
    {
      name: "TAP incomplete skip capture",
      output: "1..2\nok 1 - unavailable # SKIP missing dependency",
      expected: { passed: 0, failed: [], reportedFailed: 0, parsed: false }
    }
  ])("reads $name and gates attribution", ({ output, expected }) => {
    const report = TestReport.parse(output)
    expect(report).toMatchObject(expected)
    const clean = { passed: 1, failed: [], reportedFailed: 0, parsed: true }
    expect(TestReport.attribute(report, clean)).toEqual(
      expected.parsed
        ? { introduced: expected.failed, preexisting: [], fixed: [] }
        : undefined
    )
    expect(TestReport.attribute(clean, report)).toEqual(
      expected.parsed
        ? { introduced: [], preexisting: [], fixed: [] }
        : undefined
    )
  })

  it.each([
    "1..0",
    "1..1\nok 1 - other",
    "1..1\nok 1 - broken # SKIP unavailable",
    "1..1\nok 1 - broken # TODO",
    "1..1\nnot ok 1 - broken # TODO",
    "1..1\nok 1 - broken # EXPECTED FAILURE",
    "1..2\nok 1 - broken\nok 2 - broken",
    "1..2\nok 1 - broken\nok 2 - broken # skip"
  ])("requires an unambiguous TAP pass of the failed test in %j", (text) => {
    const base = TestReport.parse("1..1\nnot ok 1 - broken")
    expect(TestReport.attribute(TestReport.parse(text), base)?.fixed).toEqual([])
  })

  it("does not credit the surviving namesake of a deleted TAP failure", () => {
    const base = TestReport.parse("1..2\nnot ok 1 - same\nok 2 - same")
    const current = TestReport.parse("1..1\nok 1 - same")
    expect(TestReport.attribute(current, base)?.fixed).toEqual([])
  })

  it.each([
    "    ok 1 - control\n    1..1\nok 1 - suite",
    "    ok 1 - missing # SKIP\n    1..1\nok 1 - suite",
    "ok 1 - suite"
  ])("does not substitute a TAP group for its failed child in %j", (suite) => {
    const base = TestReport.parse("    not ok 1 - missing\n    1..1\nnot ok 1 - suite\nnot ok 2 - leaf\n1..2")
    const current = TestReport.parse(suite + "\nok 2 - leaf\n1..2")
    expect(base.failed).toEqual(["suite", "leaf"])
    expect(TestReport.attribute(current, base)?.fixed).toEqual(["leaf"])
  })

  it("does not credit a TAP leaf replaced with a new group", () => {
    const base = TestReport.parse("1..1\nnot ok 1 - name")
    const current = TestReport.parse("    ok 1 - child\n    1..1\nok 1 - name\n1..1")
    expect(TestReport.attribute(current, base)?.fixed).toEqual([])
  })

  it.each(["1..1\nok 1 - a\n1..1", "1..1\nok 1 - a\nBail out!"])("rejects ambiguous TAP completion %j", (text) => {
    const base = TestReport.parse("1..1\nnot ok 1 - a")
    expect(TestReport.attribute(TestReport.parse(text), base)).toBeUndefined()
  })

  // R044: `node --test --test-reporter=tap` over two files that each hold a failing `result count`.
  const nodeFailure = (position: number, name: string, location: string) =>
    [
      `# Subtest: ${name}`,
      `not ok ${position} - ${name}`,
      "  ---",
      "  duration_ms: 0.915125",
      "  type: 'test'",
      `  location: '${location}'`,
      "  failureType: 'testCodeFailure'",
      "  error: |-",
      "    Expected values to be strictly equal:",
      "    ",
      "    3 !== 4",
      "    ",
      "  code: 'ERR_ASSERTION'",
      "  ..."
    ].join("\n")
  const nodeRun = (...results: ReadonlyArray<string>) =>
    ["TAP version 13", ...results, `1..${results.length}`, `# tests ${results.length}`].join("\n")

  it("counts same-named failures in two files as two failures", () => {
    const tree = (root: string) =>
      TestReport.parse(
        nodeRun(
          nodeFailure(1, "result count", `${root}/first.test.mjs:3:1`),
          nodeFailure(2, "result count", `${root}/second.test.mjs:3:1`)
        ),
        root
      )
    const report = tree("/repo")
    expect(report).toMatchObject({
      passed: 0,
      failed: ["result count (first.test.mjs)", "result count (second.test.mjs)"],
      reportedFailed: 2,
      parsed: true
    })
    // The base tree is another directory, so the ids hold no part of it.
    expect(TestReport.attribute(report, tree("/repo/.flows-test-base/run-1"))).toEqual({
      introduced: [],
      preexisting: report.failed,
      fixed: []
    })
  })

  it("matches Windows TAP failures across trees when Node escapes the separators", () => {
    const report = TestReport.parse(
      nodeRun(
        nodeFailure(1, "same", String.raw`C:\\repo\\tests\\a.test.mjs:3:1`),
        nodeFailure(2, "same", String.raw`C:\\repo\\tests\\b.test.mjs:3:1`)
      ),
      String.raw`C:\repo`
    )
    const base = TestReport.parse(
      nodeRun(
        nodeFailure(1, "same", String.raw`D:\base\tests\a.test.mjs:3:1`),
        nodeFailure(2, "same", String.raw`D:\base\tests\b.test.mjs:3:1`)
      ),
      "D:/base/"
    )
    expect(report.failed).toEqual(["same (tests/a.test.mjs)", "same (tests/b.test.mjs)"])
    expect(TestReport.attribute(report, base)).toEqual({ introduced: [], preexisting: report.failed, fixed: [] })
  })

  it.each([
    String.raw`C:\\repo-other\\b.test.mjs:3:1`,
    String.raw`C:\\repo\\..\\b.test.mjs:3:1`,
    String.raw`..\b.test.mjs:3:1`,
    String.raw`D:\\repo\\b.test.mjs:3:1`,
    String.raw`\\\\server\\share\\b.test.mjs:3:1`
  ])("refuses attribution for a Windows TAP failure outside the runner's directory at %s", (outside) => {
    const report = TestReport.parse(
      nodeRun(nodeFailure(1, "same", String.raw`C:\\repo\\a.test.mjs:3:1`), nodeFailure(2, "same", outside)),
      String.raw`C:\repo`
    )
    expect(report).toMatchObject({ reportedFailed: 2, parsed: false })
    expect(TestReport.attribute(report, report)).toBeUndefined()
  })

  it("keeps literal backslashes in POSIX TAP filenames distinct from separators", () => {
    const report = TestReport.parse(
      nodeRun(
        nodeFailure(1, "same", String.raw`/repo/tests\a.test.mjs:3:1`),
        nodeFailure(2, "same", "/repo/tests/a.test.mjs:3:1")
      ),
      "/repo"
    )
    expect(report).toMatchObject({
      failed: [String.raw`same (tests\a.test.mjs)`, "same (tests/a.test.mjs)"],
      parsed: true
    })
  })

  it.each([
    ["a file outside the runner's directory", ["/other/a.test.mjs:3:1", "/other/b.test.mjs:3:1"], [
      "same (/other/a.test.mjs)",
      "same (/other/b.test.mjs)"
    ]],
    ["two lines of one file", ["/repo/a.test.mjs:3:1", "/repo/a.test.mjs:9:1"], [
      "same (a.test.mjs:3)",
      "same (a.test.mjs:9)"
    ]],
    ["one line of a loop", ["/repo/a.test.mjs:3:1", "/repo/a.test.mjs:3:1"], ["same (test 1)", "same (test 2)"]]
  ])("lists every failure but refuses attribution for %s", (_, places, failed) => {
    const report = TestReport.parse(
      nodeRun(...places.map((place, index) => nodeFailure(index + 1, "same", place))),
      "/repo"
    )
    expect(report).toMatchObject({ failed, reportedFailed: 2, parsed: false })
    expect(TestReport.attribute(report, report)).toBeUndefined()
  })

  it("names same-named failures by their full path when the runner's directory is unknown", () => {
    const report = TestReport.parse(
      nodeRun(nodeFailure(1, "same", "/repo/a.test.mjs:3:1"), nodeFailure(2, "same", "/repo/b.test.mjs:3:1"))
    )
    expect(report).toMatchObject({ failed: ["same (/repo/a.test.mjs)", "same (/repo/b.test.mjs)"], parsed: false })
  })

  it("does not blame a change when only one tree tells same-named tests apart", () => {
    const first = nodeFailure(1, "same", "/repo/a.test.mjs:3:1")
    const both = TestReport.parse(nodeRun(first, nodeFailure(2, "same", "/repo/b.test.mjs:3:1")), "/repo")
    const one = TestReport.parse(nodeRun(first, "ok 2 - same"), "/repo")
    expect(both).toMatchObject({ failed: ["same (a.test.mjs)", "same (b.test.mjs)"], parsed: true })
    expect(one).toMatchObject({ failed: ["same"], parsed: true })
    expect(TestReport.attribute(both, one)).toBeUndefined()
    expect(TestReport.attribute(one, both)).toBeUndefined()
  })

  it("keeps an escaped TAP directive in the test name", () => {
    const name = "literal \\# SKIP"
    const base = TestReport.parse("1..1\nnot ok 1 - " + name)
    const current = TestReport.parse("1..1\nok 1 - " + name)
    expect(TestReport.attribute(current, base)?.fixed).toEqual([name])
  })

  it.each([
    "Ran 0 tests\nOK",
    "Ran 1 test\nOK",
    "test_x (tests.Case) ... skipped 'reason'\nRan 1 test\nOK (skipped=1)",
    "test_x (tests.Case) ... expected failure\nRan 1 test\nOK (expected failures=1)",
    "=======\nFAIL: test_y (tests.Case)\ntest_x (tests.Case) ... ok\nRan 2 tests\nFAILED (failures=1)",
    "test_x (other.Case.test_x) ... ok\nRan 1 test\nOK",
    "test_x (tests.Case) ... ok\ntest_x (tests.Case) ... ok\nRan 2 tests\nOK",
    "test_x (tests.Case) ... ok\nRan 1 test\nOK (skipped=1)"
  ])("requires a positive unittest identity in %j", (text) => {
    const base = TestReport.parse("FAIL: test_x (tests.Case)\nRan 1 test\nFAILED (failures=1)")
    expect(TestReport.attribute(TestReport.parse(text), base)?.fixed).toEqual([])
  })

  it.each(["tests.Case", "tests.Case.test_x"])("matches a verbose unittest pass for %s", (id) => {
    const base = TestReport.parse("FAIL: test_x (tests.Case)\nRan 1 test\nFAILED (failures=1)")
    const current = TestReport.parse("test_x (" + id + ") ... ok\nRan 1 test\nOK")
    expect(TestReport.attribute(current, base)?.fixed).toEqual(["tests.Case.test_x"])
  })

  it.each([
    "1 passed in 0.1s",
    "test_a.py::test_x[other] PASSED\n1 passed in 0.1s",
    "test_a.py::test_x[a b] SKIPPED\n1 passed, 1 skipped in 0.1s",
    "test_a.py::test_x[a b] PASSED\ntest_a.py::test_x[a b] PASSED\n2 passed in 0.1s",
    "test_a.py::test_x[a b] PASSED\n1 skipped, 0 passed in 0.1s",
    "=== FAILURES ===\ntest_a.py::test_x[a b] PASSED\nFAILED test_b.py::test_y\n1 failed, 1 passed in 0.1s",
    "=== PASSES ===\nPASSED test_a.py::test_x[a b]\n1 passed in 0.1s",
    "test_a.py::test_x[a b] PASSED\n=== short test summary info ===\nPASSED other.py::test_x\n1 passed in 0.1s",
    "1..1\nok 1 - test_a.py::test_x[a b]"
  ])("refuses an unverified pytest fix in %j", (text) => {
    const base = TestReport.parse("FAILED test_a.py::test_x[a b] - boom\n1 failed in 0.1s")
    expect(TestReport.attribute(TestReport.parse(text), base)?.fixed).toEqual([])
  })

  it("matches a pytest short summary without counting a verbose line twice", () => {
    const base = TestReport.parse("FAILED test_a.py::test_x[a b]\n1 failed in 0.1s")
    const current = TestReport.parse([
      "test_a.py::test_x[a b] PASSED [100%]",
      "=== short test summary info ===",
      "PASSED test_a.py::test_x[a b]",
      "1 passed in 0.1s"
    ].join("\n"))
    expect(TestReport.attribute(current, base)?.fixed).toEqual(["test_a.py::test_x[a b]"])
    const summary = TestReport.parse("=== short test summary info ===\nPASSED test_a.py::test_x[a b]\n1 passed in 0.1s")
    expect(TestReport.attribute(summary, base)?.fixed).toEqual(["test_a.py::test_x[a b]"])
  })

  it.each(["", "OK\n", "ok so far\n", "not ok yet\n"])("reads pytest with captured output %j", (prefix) => {
    expect(TestReport.parse(
      prefix + [
        "FAILED tests/test_a.py::test_two - AssertionError",
        "========================= 1 failed, 1 passed in 0.10s ========================="
      ].join("\n")
    )).toMatchObject({
      passed: 1,
      failed: ["tests/test_a.py::test_two"],
      reportedFailed: 1,
      parsed: true
    })
  })

  it("keeps a failing Node TAP report authoritative despite diagnostic tallies", () => {
    const output = [
      "TAP version 13",
      "# 1 passed",
      "# Subtest: actual failure",
      "not ok 1 - actual failure",
      "1..1",
      "# tests 1",
      "# pass 0",
      "# fail 1"
    ].join("\n")
    const report = TestReport.parse(output)
    expect(report).toMatchObject({ passed: 0, failed: ["actual failure"], reportedFailed: 1, parsed: true })
    expect(TestReport.attribute(report, TestReport.parse("1..1\nnot ok 1 - actual failure"))).toEqual({
      introduced: [],
      preexisting: ["actual failure"],
      fixed: []
    })
  })

  it("ignores pytest diagnostic counts before the terminal tally", () => {
    const output = "retrying: 3 failed attempts\n=== 1 passed in 0.10s ===\n"
    expect(TestReport.parse(output)).toMatchObject({ passed: 1, failed: [], reportedFailed: 0, parsed: true })
  })

  it.each(["", "ok so far\n", "not ok yet\n"])(
    "keeps unittest diagnostics from choosing another runner: %j",
    (prefix) => {
      const output = prefix + "1 passed\nFAIL: test_x (tests.Case)\nRan 1 test in 0.001s\nFAILED (failures=1)"
      expect(TestReport.parse(output)).toMatchObject({
        passed: 0,
        failed: ["tests.Case.test_x"],
        reportedFailed: 1,
        parsed: true
      })
    }
  )

  it("refuses mixed runner completion markers", () => {
    const output = "TAP version 13\n1..1\nnot ok 1 - broken\n=== 1 passed in 0.10s ==="
    expect(TestReport.parse(output).parsed).toBe(false)
  })

  it("reads TAP", () => {
    const output = ["TAP version 13", "1..2", "ok 1 - widens", "not ok 2 - narrows"].join("\n")
    expect(TestReport.parse(output)).toMatchObject({ passed: 1, failed: ["narrows"], reportedFailed: 1, parsed: true })
  })

  it("rejects TAP outcomes without a plan", () => {
    expect(TestReport.parse("not ok 1 - narrows\n")).toMatchObject({
      passed: 0,
      failed: ["narrows"],
      reportedFailed: 1,
      parsed: false
    })
  })

  it("rejects TAP when the plan exceeds the observed outcome count", () => {
    const output = ["TAP version 13", "1..3", "ok 1 - widens", "not ok 2 - narrows"].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 1,
      failed: ["narrows"],
      reportedFailed: 1,
      parsed: false
    })
  })

  it("does not claim a complete pytest reading from a summary alone", () => {
    expect(TestReport.parse("2 failed in 0.10s\n")).toMatchObject({
      passed: 0,
      failed: [],
      reportedFailed: 2,
      parsed: false
    })
  })

  it("does not turn unittest's reported failures into passes when headers are missing", () => {
    expect(TestReport.parse("Ran 2 tests in 0.003s\n\nFAILED (failures=2)\n")).toMatchObject({
      passed: 0,
      failed: [],
      reportedFailed: 2,
      parsed: false
    })
  })

  it("rejects a pytest failure count that disagrees with the identified ids", () => {
    const output = [
      "FAILED tests/test_a.py::test_one - boom",
      "========================= 2 failed in 0.10s ========================="
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 0,
      failed: ["tests/test_a.py::test_one"],
      reportedFailed: 2,
      parsed: false
    })
  })

  it("keeps spaces inside parameterized pytest ids", () => {
    const output = [
      "tests/test_cases.py::test_value[one two] FAILED",
      "FAILED tests/test_cases.py::test_value[one two] - AssertionError",
      "========================= 1 failed in 0.10s ========================="
    ].join("\n")
    expect(TestReport.parse(output)).toMatchObject({
      passed: 0,
      failed: ["tests/test_cases.py::test_value[one two]"],
      reportedFailed: 1,
      parsed: true
    })
  })

  // R044: pytest 9.2.0 with pytest-rerunfailures 16.7 and `--reruns 2`.
  const retried = (
    id: string,
    last: string
  ) => [`${id} RERUN   [ 33%]`, `${id} RERUN   [ 33%]`, `${id} ${last}  [ 33%]`]
  const tally = "===================== 1 failed, 2 passed, 4 rerun in 0.03s ====================="
  const shortSummary = "=========================== short test summary info ============================"
  const rerunSummary = "=========================== rerun test summary info ============================"

  it.each([
    ["verbose progress", [
      ...retried("test_flaky.py::test_flaky", "PASSED"),
      "test_flaky.py::test_steady PASSED  [ 66%]",
      ...retried("test_flaky.py::test_broken", "FAILED"),
      shortSummary,
      "FAILED test_flaky.py::test_broken - assert False",
      tally
    ]],
    ["the -rR section", [
      "test_flaky.py RR..RRF   [100%]",
      rerunSummary,
      "RERUN test_flaky.py::test_flaky",
      "RERUN test_flaky.py::test_flaky",
      "PASSED test_flaky.py::test_flaky",
      "RERUN test_flaky.py::test_broken",
      "RERUN test_flaky.py::test_broken",
      "FAILED test_flaky.py::test_broken",
      tally
    ]]
  ])("keeps the retry history that %s reports", (_, lines) => {
    expect(TestReport.parse(lines.join("\n"))).toMatchObject({
      passed: 2,
      failed: ["test_flaky.py::test_broken"],
      reportedFailed: 1,
      parsed: true,
      reruns: 4,
      recovered: [{ id: "test_flaky.py::test_flaky", attempts: 3 }]
    })
  })

  it("counts reruns it cannot name, and adds nothing to a run without any", () => {
    const quiet = TestReport.parse("test_flaky.py RR.   [100%]\n1 passed, 2 rerun in 0.03s")
    expect(quiet).toMatchObject({ passed: 1, failed: [], parsed: true, reruns: 2 })
    expect(quiet).not.toHaveProperty("recovered")
    const clean = TestReport.parse("test_a.py::test_x PASSED\n1 passed in 0.03s")
    expect(clean).not.toHaveProperty("reruns")
    expect(clean).not.toHaveProperty("recovered")
  })

  it("says plainly when it recognised nothing", () => {
    // A wrong failure set is worse than none: attribution is built on it.
    expect(TestReport.parse("Segmentation fault (core dumped)\n")).toEqual({
      passed: 0,
      failed: [],
      reportedFailed: undefined,
      parsed: false
    })
    expect(TestReport.parse("")).toEqual({ passed: 0, failed: [], reportedFailed: undefined, parsed: false })
  })

  it("differences two runs into the three sets attribution needs", () => {
    expect(TestReport.attribute(
      TestReport.parse("1..3\nnot ok 1 - a\nnot ok 2 - b\nok 3 - c"),
      TestReport.parse("1..3\nok 1 - a\nnot ok 2 - b\nnot ok 3 - c")
    )).toEqual({
      introduced: ["a"],
      preexisting: ["b"],
      fixed: ["c"]
    })
  })

  it("suppresses attribution when either report is incomplete", () => {
    const complete: TestReport.Report = {
      passed: 1,
      failed: ["tests/test_a.py::test_one"],
      reportedFailed: 1,
      parsed: true
    }
    const incomplete: TestReport.Report = { passed: 0, failed: [], reportedFailed: 2, parsed: false }
    expect(TestReport.attribute(complete, incomplete)).toBeUndefined()
    expect(TestReport.attribute(incomplete, complete)).toBeUndefined()
  })

  it("rejects duplicate unittest tally fields rather than overwriting an earlier count", () => {
    expect(TestReport.parse("Ran 2 tests in 0.001s\nOK (skipped=1, skipped=1)")).toMatchObject({
      passed: 0,
      failed: [],
      reportedFailed: undefined,
      parsed: false
    })
  })

  it("retains identified unittest failures from a capture without its Ran line", () => {
    expect(TestReport.parse("ERROR: test_x (tests.Case)\nFAILED (errors=1)")).toMatchObject({
      passed: 0,
      failed: ["tests.Case.test_x"],
      reportedFailed: 1,
      parsed: false
    })
  })

  it("requires failure summaries to agree with unittest run totals and completion status", () => {
    expect(TestReport.parse("Ran 1 test in 0.001s\nFAILED")).toMatchObject({
      passed: 1,
      failed: [],
      reportedFailed: 0,
      parsed: false
    })
    expect(TestReport.parse("FAIL: test_x (tests.Case)\nRan 0 tests in 0.001s\nFAILED (failures=1)")).toMatchObject({
      passed: 0,
      failed: ["tests.Case.test_x"],
      reportedFailed: 1,
      parsed: false
    })
  })

  it("accepts a complete empty TAP plan and refuses a skip-only pytest summary without pass or failure counts", () => {
    expect(TestReport.parse("TAP version 13\n1..0")).toMatchObject({
      passed: 0,
      failed: [],
      reportedFailed: 0,
      parsed: true
    })
    expect(TestReport.parse("=== 1 skipped in 0.01s ===")).toEqual({
      passed: 0,
      failed: [],
      reportedFailed: undefined,
      parsed: false
    })
  })
})
