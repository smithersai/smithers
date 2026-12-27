// Explicit Node entry: node --experimental-strip-types test/formal/run-history/check.mjs
// No Vitest dependency, generated files, network, or persistent fixtures.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { performance } from 'node:perf_hooks'
import { Effect, Stream } from 'effect'
import * as History from '../../../src/cli/RunHistory.ts'
import * as Projection from '../../../src/history/Projection.ts'
import { terminalSafeJson } from '../../../src/internal/Failure.ts'

export const event = (sequence, payload, kind = 'state') =>
  ({ sequence, payload, kind, runId: 'historical', occurredAt: sequence })
const read = (values, limits, selected = 'execution') =>
  Effect.runPromise(History.read(Stream.fromIterable(values), 'historical', limits, selected))
const encoded = value => Buffer.byteLength(JSON.stringify(value)) + 1
const engine = (sequence, type, data, generation = 0, executionId = 'execution') =>
  event(sequence, { executionId, generation, eventType: type, payload: data }, 'control.engine.event')

export async function checkRetention(reference) {
  let seed = 4438
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n }
  let cases = 0
  for (let trial = 0; trial < 100; trial++) {
    const values = Array.from({ length: 1 + random(90) }, (_, i) =>
      event(i * 3 + 1, { text: ['é', '😀', '\ud800', '\n', 'x'][random(5)].repeat(random(25)) }))
    const sizes = values.map(encoded)
    const limits = { maxEvents: random(15), maxBytes: 50 + random(2200), maxEventBytes: 10000 }
    let expected = []
    for (const value of values) {
      expected.push(value)
      while (expected.length > limits.maxEvents || expected.reduce((sum, e) => sum + encoded(e), 0) > limits.maxBytes)
        expected.shift()
    }
    const result = await read(values, limits)
    assert.deepEqual(result.events, expected, `seed 4438 trial ${trial}`)
    if (result.history) {
      assert.equal(result.history.events, values.length)
      assert.equal(result.history.bytes, sizes.reduce((a, b) => a + b, 0))
      assert.equal(result.history.omittedEvents, values.length - expected.length)
      assert.equal(result.history.omittedBytes, sizes.slice(0, values.length - expected.length).reduce((a, b) => a + b, 0))
    }
    if (reference) {
      const output = execFileSync(reference, [String(limits.maxEvents), String(limits.maxBytes), ...sizes.map(String)], { encoding: 'utf8' }).trim()
      assert.deepEqual(output ? output.split(',').map(Number) : [], result.events.map(encoded))
      const fold = Projection.make(true)
      let state = fold.initial
      for (const value of values) state = fold.reduce(state, { ...value, seq: value.sequence, eventType: value.kind }, undefined)
      const replay = execFileSync(reference, ['replay', ...values.map(value => String(value.sequence))], { encoding: 'utf8' }).trim()
      assert.deepEqual(replay.split(',').map(Number), fold.finish(state).events.map(value => value.seq))
    }
    cases++
  }
  // Force the queue's 1024-entry head compaction repeatedly.
  const values = Array.from({ length: 6000 }, (_, i) => event(i, { i }))
  assert.deepEqual((await read(values, { maxEvents: 7, maxBytes: 10000, maxEventBytes: 1000 })).events, values.slice(-7))
  return cases + 1
}

export async function checkFields() {
  const text = 'é😀\ud800\u0085\n/~'.repeat(257)
  const values = [event(7, { 'a/b~c': 'wrong' }), event(7, { 'a/b~c': text })]
  const path = '/events/7:1/payload/a~1b~0c'
  let offset = 0, recovered = '', pages = 0
  while (offset < text.length) {
    const result = await Effect.runPromise(History.field(Stream.fromIterable(values), path, 100, { offset, length: 31 }))
    assert.equal(result.bytes, Buffer.byteLength(JSON.stringify(text)))
    assert.equal(result.value, text.slice(offset, offset + result.page.length))
    assert.ok(Buffer.byteLength(terminalSafeJson(JSON.stringify(result))) < 2048)
    recovered += result.value
    offset += result.page.length
    assert.ok(result.page.length > 0)
    pages++
  }
  assert.equal(recovered, text)
  for (const pointer of ['/events/7:2/payload', '/events/7/payload/a~2b', '/events/7/payload/toString']) {
    await assert.rejects(Effect.runPromise(History.field(Stream.fromIterable(values), pointer)))
  }
  const depth = 30000
  const nested = JSON.parse('['.repeat(depth) + '0' + ']'.repeat(depth))
  assert.equal(History.jsonBytes(nested), depth * 2 + 1)
  const omitted = await Effect.runPromise(History.field(Stream.make(event(1, nested)), '/events/1/payload', 100))
  assert.equal(omitted.omitted, true)
  assert.equal(omitted.bytes, depth * 2 + 1)
  return pages
}

export async function checkEpochs(reference) {
  const limits = { maxEvents: 1, maxBytes: 1000, maxEventBytes: 1000 }
  // Delayed previous-generation events must not revive archived activity.
  for (let generation = 1; generation <= 20; generation++) {
    const values = [engine(1, 'flows.engine.node-scheduled', { kind: 'ActionCall', nodeId: 'old' }, generation - 1),
      event(2, { executionId: 'execution', generation, reason: 'rewound' }, 'control.engine.projection-gap'),
      engine(3, 'flows.engine.node-scheduled', { kind: 'ActionCall', nodeId: 'stale' }, generation - 1)]
    const stale = await read(values, limits)
    assert.equal(stale.history.currentNode, undefined)
    assert.equal(stale.history.currentNodeUnavailable, true)
    if (reference) {
      const output = execFileSync(reference, ['epoch', `s${generation - 1}`, `g${generation}`, `s${generation - 1}`], { encoding: 'utf8' }).trim()
      assert.equal(output, `${generation},false`)
      assert.equal(output.endsWith(',true'), stale.history.currentNode !== undefined)
    }
    values.push(engine(4, 'flows.engine.node-scheduled', { kind: 'ActionCall', nodeId: 'fresh', action: 'fresh.action' }, generation))
    const fresh = await read(values, limits)
    assert.equal(fresh.history.currentNode, 'fresh.action')
    if (reference) {
      const output = execFileSync(reference, ['epoch', `s${generation - 1}`, `g${generation}`, `s${generation - 1}`, `s${generation}`], { encoding: 'utf8' }).trim()
      assert.equal(output, `${generation},true`)
      assert.equal(output.endsWith(',true'), fresh.history.currentNode !== undefined)
    }
    values.push(engine(5, 'flows.engine.node-settled', { nodeId: 'fresh' }, generation))
    assert.equal((await read(values, limits)).history.currentNode, undefined)
  }
  return 20
}

// Single-execution abstraction: gap generations are at least the current
// watermark. Stale gap handling and ancestor invalidation are outside this bridge.
export async function checkGenerationTraces(reference) {
  let seed = 44386949
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n }
  for (let trial = 0; trial < 100; trial++) {
    const operations = [], values = []
    let watermark = 0, active = false
    for (let index = 0; index < 24; index++) {
      if (random(3) === 0) {
        watermark += random(4)
        active = false
        operations.push(`g${watermark}`)
        values.push(event(index, { executionId: 'execution', generation: watermark, reason: 'rewound' }, 'control.engine.projection-gap'))
      } else {
        const generation = Math.max(0, watermark + random(5) - 2)
        if (generation >= watermark) { watermark = generation; active = true }
        operations.push(`s${generation}`)
        values.push(engine(index, 'flows.engine.node-scheduled', { kind: 'ActionCall', nodeId: `node-${index}` }, generation))
      }
    }
    const result = await read(values, { maxEvents: 1, maxBytes: 1000, maxEventBytes: 1000 })
    assert.equal(result.history.currentNode !== undefined, active, `generation trace seed 44386949 trial ${trial}: ${operations}`)
    if (reference) {
      const output = execFileSync(reference, ['epoch', ...operations], { encoding: 'utf8' }).trim()
      assert.equal(output, `${watermark},${active}`, `compiled epoch trial ${trial}`)
      assert.equal(output.endsWith(',true'), result.history.currentNode !== undefined)
    }
  }
  return 100
}

export async function checkPerformance() {
  const started = performance.now()
  const payload = { text: 'é'.repeat(512 * 1024) }
  const values = Array.from({ length: 32 }, (_, i) => event(i, payload))
  const result = await read(values, { maxEvents: 4, maxBytes: 8192, maxEventBytes: 1024 })
  assert.equal(result.history.events, 32)
  assert.ok(result.history.bytes > 16 * 1024 * 1024)
  assert.ok(result.events.reduce((sum, value) => sum + encoded(value), 0) <= 8192)
  assert.ok(result.history.truncatedFields.length > 0)
  const elapsedMs = performance.now() - started
  assert.ok(elapsedMs < 30000, `32 MiB repeated payload projection took ${elapsedMs}ms`)
  return { elapsedMs, originalBytes: result.history.bytes, retainedEvents: result.events.length }
}

export function checkJson() {
  let seed = 9004438
  const random = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n }
  const atoms = [null, true, false, 0, -0, 1e100, -1e-100, 'é😀', '\ud800', '\udfff', '\u0085\u202e', '\n\t"\\']
  const make = depth => {
    if (depth === 0 || random(3) === 0) return atoms[random(atoms.length)]
    if (random(2)) return Array.from({ length: random(7) }, () => make(depth - 1))
    return Object.fromEntries(Array.from({ length: random(7) }, (_, i) => [String(atoms[random(atoms.length)]) + i, make(depth - 1)]))
  }
  for (let trial = 0; trial < 500; trial++) {
    const value = make(5)
    assert.equal(History.jsonBytes(value), Buffer.byteLength(JSON.stringify(value)), `JSON seed 9004438 trial ${trial}`)
    const formatted = Buffer.byteLength(terminalSafeJson(JSON.stringify(value, null, 2)))
    assert.equal(History.jsonBytes(value, { indent: 2, initialDepth: 0, maxDepth: 40, maxBytes: Infinity }), formatted)
    if (formatted > 1) assert.equal(History.jsonBytes(value, { indent: 2, initialDepth: 0, maxDepth: 40, maxBytes: formatted - 1 }), Infinity)
  }
  return 500
}

if (import.meta.main) {
  console.log(JSON.stringify({ json: checkJson(), retention: await checkRetention(process.argv[2]), pages: await checkFields(), epochs: await checkEpochs(process.argv[2]), generationTraces: await checkGenerationTraces(process.argv[2]), performance: await checkPerformance() }))
}
