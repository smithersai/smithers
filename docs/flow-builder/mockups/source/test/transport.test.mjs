import assert from "node:assert/strict"
import { test } from "node:test"

import { indexNodes, inputTarget, MORNING_TRIAGE, NODE_BY_ID } from "../src/flow.ts"
import { LIBRARY } from "../src/library.ts"
import { advancePlayback, demoAt, togglePlayback } from "../src/playback.ts"
import { FRAMES } from "../src/script.ts"

test("play resumes the paused demo and drops the library selection", () => {
  const library = { flowId: LIBRARY[0].id, index: 20, playing: false, pick: "check.lint" }
  assert.equal(advancePlayback(library), library)
  const resumed = togglePlayback(library)
  assert.equal(resumed.flowId, MORNING_TRIAGE.id)
  assert.equal(resumed.index, 20)
  assert.equal(resumed.pick, undefined)
  assert.equal(advancePlayback(resumed).index, 21)
})

test("the last frame stops and the next play starts at the beginning", () => {
  const last = FRAMES.length - 1
  const end = advancePlayback(demoAt(last - 1))
  assert.equal(end.index, last)
  assert.equal(end.playing, false)
  assert.equal(advancePlayback(end), end)
  for (const flowId of [MORNING_TRIAGE.id, LIBRARY[0].id]) {
    assert.deepEqual(togglePlayback({ ...end, flowId, pick: "test" }), demoAt(0))
  }
})

test("pause and automatic playback keep a drawer pick or dismissal until a seek", () => {
  for (const pick of ["issues", null]) {
    const paused = togglePlayback({ ...demoAt(20), pick })
    assert.equal(paused.playing, false)
    assert.equal(advancePlayback(paused), paused)
    const next = advancePlayback(togglePlayback(paused))
    assert.equal(next.pick, pick)
    assert.equal(demoAt(next.index - 1, false).pick, undefined)
  }
})

test("input references resolve against the visible flow, including dotted node ids", () => {
  const gate = indexNodes(LIBRARY.find((flow) => flow.id === "pr-gate"))
  assert.equal(inputTarget(gate, "check.lint.result"), "check.lint")
  assert.equal(inputTarget(gate, "issues"), undefined)
  assert.equal(inputTarget(NODE_BY_ID, "triage.issue"), "triage")
  assert.equal(inputTarget(NODE_BY_ID, "payload.repo"), undefined)
  assert.equal(inputTarget(NODE_BY_ID, "check.lint"), undefined)
  assert.equal(inputTarget(NODE_BY_ID), undefined)
})
