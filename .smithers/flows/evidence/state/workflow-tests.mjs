import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pages, workflow } from './workflow-cases.mjs'

async function inspectAttempt(kind, input, mutate) {
  const data = pages(kind, input)
  mutate?.(data.jobs)
  const calls = []
  const adapter = workflow(kind, async url => {
    calls.push(url)
    return Response.json(url.includes('/workflows/') ? data.runs : data.jobs)
  })
  const receipt = await adapter.read(new AbortController().signal)
  assert.equal(calls.length, 2)
  assert.ok(calls[1].endsWith('/runs/42/attempts/' + (input.attempt ?? 1) + '/jobs?per_page=50'))
  return receipt
}

test('a dispatch cannot borrow a successful job from the previous attempt', async () => {
  for (const attempt of [2, 3, 19]) {
    const input = { attempt, jobs: ['success', 'success'] }
    assert.equal((await inspectAttempt('release', input)).status, 'pass')
    const mixed = await inspectAttempt('release', input, page => { page.jobs[1].run_attempt-- })
    assert.equal(mixed.status, 'partial')
    assert.equal(mixed.references, undefined)
  }
})

test('a required failure blocks before the deadline even while a sibling runs', async () => {
  const early = await inspectAttempt('budget', {})
  assert.equal(early.status, 'fail')
  assert.match(early.detail, /Required job failed/)
  assert.deepEqual(early.references.slice(1).map(ref => ref.label), ['Failed job · job0', 'Running job · job1'])
  const rerun = await inspectAttempt('budget', { attempt: 2 })
  assert.equal(rerun.status, 'partial')
  assert.doesNotMatch(rerun.detail, /Target missed|first job after/i)
})

test('cancelled work needs an observed step in the closed job interval to establish a start', async () => {
  for (const observed of [99, 100, 500, 501]) {
    const row = await inspectAttempt('ran', { observed })
    assert.equal(row.references.some(ref => ref.label.includes('First job after 1 min')), observed === 100 || observed === 500)
  }
})

test('a cancellation without steps or a runner cannot imply execution time', async () => {
  const idle = await inspectAttempt('idle', {})
  assert.equal(idle.references?.[0]?.label, 'Cancelled job · job0 · no runner recorded')
  assert.doesNotMatch(idle.detail, /first job after|running for/i)
})

test('generated job pages preserve release, budget and cancellation evidence under reordering', async () => {
  let seed = 0xf2074c14
  const draw = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed * n / 2 ** 32)
  }
  for (let i = 0; i < 128; i++) {
    const jobs = Array.from({ length: 1 + draw(50) }, () => ['success', 'skipped', 'failure', 'cancelled'][draw(4)])
    if (i % 4 === 0) jobs.fill('success')
    const clean = jobs.includes('success') && jobs.every(job => ['success', 'skipped'].includes(job))
    const release = await inspectAttempt('release', { jobs, attempt: 1 + draw(5) }, page => {
      if (draw(2)) page.jobs.reverse()
    })
    assert.equal(release.status, clean ? 'pass' : 'partial', 'dispatch ' + i)
    const failed = draw(2) === 1
    const open = [failed ? 'failure' : 'success', 'in_progress']
    const budget = await inspectAttempt('budget', { jobs: open }, page => { if (draw(2)) page.jobs.reverse() })
    assert.equal(budget.status, failed ? 'fail' : 'pending', 'budget ' + i)
    const first = draw(501)
    const observed = draw(601)
    const ran = await inspectAttempt('ran', { first, observed })
    const delay = 'First job after ' + Math.floor(first / 60) + ' min'
    assert.equal(ran.references.some(ref => ref.label.includes(delay)), first <= observed && observed <= 500, 'start ' + i)
    const assigned = draw(2) === 1
    const idle = await inspectAttempt('idle', {}, page => { if (assigned) page.jobs[0].runner_id = 1 + draw(1000) })
    assert.equal(Boolean(idle.references?.some(ref => ref.label.includes('no runner recorded'))), !assigned, 'runner ' + i)
  }
})
