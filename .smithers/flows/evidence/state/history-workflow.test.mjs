import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pages, workflow } from './workflow-cases.mjs'
import { replayCase } from './history-replay-cases.mjs'

test('generated page boundaries and attempt contamination never certify incomplete release jobs', async () => {
  let checks = 0
  for (const size of [0, 1, 2, 49, 50]) for (const delta of [-1, 0, 1, 50]) for (const defect of ['none', 'duplicate', 'attempt', 'revision', 'run']) {
    const data = pages('release', { attempt: 7, jobs: Array(size).fill('success') })
    data.jobs.total_count = size + delta
    if (size && defect !== 'none') {
      const row = data.jobs.jobs.at(-1)
      if (defect === 'duplicate') row.id = 1
      if (defect === 'attempt') row.run_attempt = 6
      if (defect === 'revision') row.head_sha = 'a'.repeat(40)
      if (defect === 'run') row.run_id = 41
    }
    let calls = 0
    const source = workflow('release', async url => { calls++; return Response.json(url.includes('/workflows/') ? data.runs : data.jobs) })
    const row = await source.read(new AbortController().signal)
    const contaminated = size > 0 && defect !== 'none' && !(defect === 'duplicate' && size === 1)
    const complete = size > 0 && delta === 0 && !contaminated
    assert.equal(row.status === 'pass', complete, JSON.stringify({ size, delta, defect, row }))
    assert.equal(calls, 2, 'job count must not cause unbounded pagination')
    checks++
  }
  assert.equal(checks, 100)
})

test('generated replay histories preserve earlier failure, dispute and omission independently of clean head', () => {
  let seed = 0x47d345a9
  const draw = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed * n / 2 ** 32) }
  for (let trial = 0; trial < 512; trial++) {
    const states = Array.from({ length: 2 + draw(30) }, () => draw(64))
    states[states.length - 1] = 0
    const stopped = draw(2) === 1, omitted = draw(2) === 1
    const { read, report } = replayCase(states, { stopped, omitted })
    const result = read()
    const rows = report.commits
    const disputed = row => row.mismatches.length || row.normal.ok !== row.baseline.ok
    const incomplete = row => row.normal.counts.skipped || row.baseline.counts.skipped || row.notReplayed
    assert.equal(result.passed, rows.filter(row => row.normal.ok && !incomplete(row) && !disputed(row)).length)
    assert.equal(result.bothFailed, rows.filter(row => !row.normal.ok && !disputed(row)).length)
    assert.equal(result.disputed, rows.filter(disputed).length)
    assert.equal(result.incomplete, stopped || omitted || rows.some(incomplete))
    assert.equal(result.headPassed, true)
    assert.equal(result.hits + result.ran + result.skipped, 3 * states.length - rows.filter(row => !row.normal.ok).length)
    assert.doesNotMatch(JSON.stringify(result), /private mismatch|omitted step|disk budget/)
    // A valid prefix never proves the missing head, regardless of earlier passes.
    report.commits.pop()
    report.mismatches = report.commits.reduce((n, row) => n + row.mismatches.length, 0)
    assert.equal(read().headPassed, false)
    assert.equal(read().incomplete, true)
    // Repeated or reordered commits are not a valid history prefix.
    report.commits[0].commit = report.firstRun.commit
    assert.equal(read(), undefined)
  }
})

test('maximum replay reads each baseline once within the elapsed time budget', () => {
  const { read, report } = replayCase(Array(1000).fill(0))
  let visits = 0
  for (const row of report.commits) {
    const baseline = row.baseline
    Object.defineProperty(row, 'baseline', { get() { visits++; return baseline } })
  }
  const start = performance.now()
  for (let i = 0; i < 20; i++) {
    const result = read()
    assert.equal(result.pairs, 1000)
    assert.equal(result.passed, 1000)
    assert.equal(result.headPassed, true)
  }
  assert.equal(visits, 20000)
  assert.ok(performance.now() - start < 1000, '20 maximum-size replays must finish within 1 second')
})

test('generated cancellations preserve only the queue-delay minute justified by every possible start', async () => {
  const { queueCase } = await import('./history-queue-cases.mjs')
  const times = [0, 59, 60, 61, 119, 120, 121, 499]
  for (const first of times) for (const possible of times) {
    const expected = Math.floor(Math.min(first, possible) / 60) === Math.floor(first / 60)
    for (const reverse of [false, true]) {
      const { claimed, row } = await queueCase(first, possible, { reverse })
      assert.equal(claimed, expected, JSON.stringify({ first, possible, reverse, row }))
      if (claimed) assert.ok(row.references.some(ref => ref.label.includes(`First job after ${Math.floor(first / 60)} min`)))
    }
    assert.equal((await queueCase(first, possible, { attempt: 2 })).claimed, false, 'reruns retain original creation time')
    assert.equal((await queueCase(first, possible, { complete: false })).claimed, false, 'unseen jobs can change the minimum')
  }
})
