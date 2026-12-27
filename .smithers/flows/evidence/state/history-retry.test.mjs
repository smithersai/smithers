import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retryCase } from './history-retry-cases.mjs'

test('generated discarded timers and strict budget boundaries distinguish measured from remembered failures', () => {
  for (const total of [0, 1, 99.96, 100, 100.04, 1000, 300000]) {
    for (const discarded of [0, total / 2, total, total + 0.04, total + 1, -1, NaN, Infinity]) {
      for (const budget of [1, 100, 1000, 300000]) {
        const result = retryCase(total, discarded, budget).read()
        const valid = Number.isFinite(discarded) && discarded >= 0 && discarded <= total + 0.05
        assert.equal(result !== undefined, valid, JSON.stringify({ total, discarded, budget }))
        if (!valid) continue
        const measured = Math.min(discarded, total)
        assert.equal(result.failedAttempts[0].ms, measured)
        assert.equal(result.discardedTests[0].ms, measured)
        assert.equal(Boolean(result.slowRetry), total >= budget)
        if (result.slowRetry) assert.equal(result.slowRetry.targetMs, total)
      }
    }
  }
  for (const current of [true, false]) for (const measured of [true, false]) {
    const result = retryCase(1000, 100, 500, { current, measured }).read()
    if (!current && measured) assert.equal(result, undefined)
    else {
      assert.equal(result.failedAttempts.length, Number(current && measured))
      assert.equal(Boolean(result.slowRetry), current && measured)
    }
  }
  for (const status of ['failed', 'hit', 'skipped']) assert.equal(retryCase(1000, 100, 500, { status }).read(), undefined)
})

test('case diagnostics only name validated causes and bounded measured durations', () => {
  for (const cause of ['assertion', 'timeout', 'failure', 'private error']) for (const ms of [-1, 0, 100, 101, 86400000, 'private']) {
    const { read, row } = retryCase(1000, 100, 500)
    row.discardedCase = { backend: 'sqlite', index: 2, total: 3, reason: cause, ms }
    const result = read()
    const known = cause !== 'private error'
    const timed = known && Number.isInteger(ms) && ms >= 0 && ms <= 100
    assert.equal(result.slowRetry.matrix, 'sqlite case 2 of 3' + (known ? ` (${cause}${timed ? ', ' + ms + 'ms' : ''})` : ''))
    assert.doesNotMatch(JSON.stringify(result), /private/)
  }
})

test('bounded retry ranking agrees with full-sort oracle across shard and ingestion order', async () => {
  const { workspaceResults } = await import('./WorkspaceResults.ts')
  const { reason } = await import('./history-retry-cases.mjs')
  let seed = 0xc62151dd
  const draw = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed * n / 2 ** 32) }
  for (let trial = 0; trial < 32; trial++) {
    const expected = 1 + draw(8), labels = new Map(), oracle = []
    const shards = Array.from({ length: expected }, (_, index) => {
      const results = Array.from({ length: 20 + draw(50) }, (_, i) => {
        const label = `//pkg:test${i}`, name = `Test ${i}`, ms = draw(20)
        labels.set(label, name)
        oracle.push({ name, ms, shard: index })
        return { label, status: 'ran', durationMs: 1000 + draw(1000), notStored: reason, parts: { ms: { failedConfinement: ms } } }
      })
      return { index, report: { version: 1, ok: true, shard: { index, count: expected }, results,
        counts: { ran: results.length, hit: 0, failed: 0, skipped: 0 } } }
    })
    // Full materialization/sort is deliberately a different algorithm from bounded ingestion.
    const ranked = oracle.toSorted((a, b) => b.ms - a.ms || a.shard - b.shard || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const result = workspaceResults(expected, shards, labels)
    assert.deepEqual(result.failedAttempts, ranked.slice(0, 4))
    assert.equal(result.rows, oracle.length)
    for (const shard of shards) shard.report.results.reverse()
    shards.reverse()
    assert.deepEqual(workspaceResults(expected, shards, labels).failedAttempts, ranked.slice(0, 4))
  }
})

test('largest allowed shard bounds retained retry examples and finishes within the elapsed time budget', async () => {
  const { workspaceResults } = await import('./WorkspaceResults.ts')
  const { reason } = await import('./history-retry-cases.mjs')
  const results = Array.from({ length: 50000 }, (_, i) => ({ label: '//pkg:test' + i, status: 'ran', durationMs: i + 1,
    notStored: reason, parts: { ms: { failedConfinement: i / 2 } } }))
  const shard = { index: 0, report: { version: 1, ok: true, shard: { index: 0, count: 1 }, results,
    counts: { ran: 50000, hit: 0, failed: 0, skipped: 0 } } }
  const start = performance.now()
  const result = workspaceResults(1, [shard])
  assert.equal(result.rows, 50000)
  assert.equal(result.failedAttempts.length, 4)
  assert.deepEqual(result.failedAttempts.map(row => row.ms), [24999.5, 24999, 24998.5, 24998])
  assert.ok(performance.now() - start < 3000, 'largest allowed shard must finish within 3 seconds')
  results.push({ ...results[0], label: '//pkg:overflow' })
  shard.report.counts.ran++
  assert.equal(workspaceResults(1, [shard]), undefined, 'oversized shard must reject before claiming evidence')
})
