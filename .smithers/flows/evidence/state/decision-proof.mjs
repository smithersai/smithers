import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pages, workflow } from './workflow-cases.mjs'
import { decisionAt, rowAt } from './decision-cases.mjs'
import { npmCommand } from './Sources.ts'
import { live } from '../../../../apps/ci-site/ops/cloud-health.mjs'

function audit(model, proofs) {
  const run = (...args) => execFileSync(process.env.LEAN || 'lean', args, {
    cwd: import.meta.dirname, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024
  })
  const version = readFileSync(new URL('./lean-toolchain', import.meta.url), 'utf8').trim().split(':v')[1]
  assert.ok(run('--version').includes('version ' + version + ','))
  const lines = run('-DwarningAsError=true', '--run', model + '.lean').trim().split('\n')
  for (const name of proofs) {
    const line = lines.shift()
    const prefix = "'" + model + '.' + name + "' "
    assert.ok(line.startsWith(prefix), line)
    if (line === prefix + 'does not depend on any axioms') continue
    const used = line.slice(prefix.length).match(/^depends on axioms: \[(.+)\]$/)?.[1].split(', ')
    assert.ok(used?.every(item => ['propext', 'Classical.choice', 'Quot.sound'].includes(item)), line)
  }
  return lines
}

test('the reader agrees with every boundary pair emitted by Decision.lean', async () => {
  const lines = audit('Decision', ['fresh_window', 'progress_spec', 'rollback', 'full_count', 'verified_iff_full'])
  assert.equal(lines.length, 48 ** 2)
  const seen = new Set()
  for (const line of lines) {
    const fields = line.split(' ')
    assert.equal(fields.length, 8, line)
    const [a, s, x, b, t, y, passed] = fields.slice(0, 7).map(Number)
    seen.add(fields.slice(0, 6).join(' '))
    const decision = await decisionAt([rowAt(a, s, x), rowAt(b, t, y)], 1000, 100)
    assert.equal(decision.progress.passed, passed, line)
    assert.equal(decision.verdict, fields[7], line)
  }
  assert.equal(seen.size, 48 ** 2)
})

test('validated workflow pages agree with the four decision rules in Workflow.lean', async () => {
  const lines = audit('Workflow', ['clean_iff', 'advisory', 'certificate', 'outsideInterval', 'pending_iff', 'witnessed', 'no_execution_claim'])
  assert.equal(lines.length, 94)
  const cases = new Set()
  for (const line of lines) {
    const [kind, ...args] = line.split(' ')
    const expected = args.pop()
    assert.ok(['true', 'false'].includes(expected), line)
    cases.add([kind, ...args].join(' '))
    const outcomes = ['success', 'skipped', 'failure', 'cancelled']
    const data = kind === 'page' ? pages('release', { attempt: 2, jobs: Array(50).fill('success') })
      : pages(kind, kind === 'release' ? { jobs: args.map(i => outcomes[i]) }
      : kind === 'budget' ? { age: Number(args[0]), jobs: [args[1] === 'true' ? 'failure' : 'success', 'in_progress'] }
      : kind === 'ran' ? { first: Number(args[0]), observed: Number(args[1]) } : {})
    if (kind === 'page') {
      data.jobs.total_count = Number(args[0])
      data.jobs.jobs[0].run_attempt = Number(args[1])
    }
    if (kind === 'idle') {
      const [cancelled, empty, zero, unnamed] = args.map(value => value === 'true')
      Object.assign(data.jobs.jobs[0], {
        conclusion: cancelled ? 'cancelled' : 'skipped', steps: empty ? [] : [{ status: 'queued' }],
        runner_id: zero ? 0 : 1, runner_name: unnamed ? '' : 'worker'
      })
    }
    const source = workflow(kind === 'page' ? 'release' : kind, async url => Response.json(url.includes('/workflows/') ? data.runs : data.jobs))
    const row = await source.read(new AbortController().signal)
    const label = kind === 'ran' ? 'First job after' : 'no runner recorded'
    const positive = expected === 'true'
    if (kind === 'release' || kind === 'page') assert.equal(row.status, positive ? 'pass' : 'partial', line)
    else if (kind === 'budget') {
      assert.equal(row.status, positive ? 'fail' : 'pending', line)
      assert.equal(row.detail.includes('Target missed'), Number(args[0]) >= 601, line)
      assert.equal(row.references.some(ref => ref.label === 'Failed job · job0'), args[1] === 'true', line)
    } else {
      assert.equal(row.status, kind === 'ran' ? 'pending' : 'fail', line)
      assert.equal(Boolean(row.references?.some(ref => ref.label.includes(label))), positive, line)
    }
  }
  assert.equal(cases.size, 16 + 4 + 8 + 50 + 16)
})

// Historical be44ad8f and b0c52d0c: proof outputs are consumed by production adapters.
test('Identity.lean contracts agree with all manifest and Cloud adapter combinations', async () => {
  const lines = audit('Identity', ['manifest_iff', 'missing_alias', 'cloud_iff', 'wrong_route'])
  const seen = new Set()
  for (const line of lines) {
    const [kind, ...values] = line.split(' ')
    const expected = values.pop() === 'true'
    const [a, b, c, d, e, f] = values.map(value => value === 'true')
    seen.add(line)
    if (kind === 'cloud') {
      const result = await live('cloudApi', async () => ({ status: a ? 200 : 206,
        data: { ok: b, ...(c ? { service: 'smithers-sh' } : {}) },
        cacheContract: d ? 'result-only-v1' : null }))
      assert.equal(result.ok, expected, line)
    } else {
      assert.equal(kind, 'manifest')
      const source = npmCommand({ id: 'npm', label: 'npm', owner: 'ops', ttlMs: 1000 },
        async () => Response.json({ name: c ? 'smthrs' : 'other', version: d ? '1.0.0' : '2.0.0',
          bin: { smthrs: e ? 'cli' : '', smithers: f ? 'cli' : '' } },
        { status: a ? 200 : 206, headers: b ? {} : { 'content-range': 'bytes 0-20/40' } }),
        'smthrs', ['smthrs', 'smithers'], '1.0.0')
      let accepted = false
      try { accepted = (await source.read(new AbortController().signal)).status === 'pass' } catch {}
      assert.equal(accepted, expected, line)
    }
  }
  assert.equal(lines.length, 80)
  assert.equal(seen.size, 80)
})

test('Replay.lean persistence rules agree with production across all paired outcomes and omission flags', async () => {
  const { replayCase } = await import('./history-replay-cases.mjs')
  const lines = audit('Replay', ['skipped_incomplete', 'failure_persistence', 'dispute_persistence', 'omission_persistence', 'prefix_incomplete'])
  const seen = new Set()
  for (const line of lines) {
    const [a, b, stopped, omitted, passed, bothFailed, disputed, incomplete] = line.split(' ')
    seen.add([a, b, stopped, omitted].join(' '))
    const result = replayCase([Number(a), Number(b), 0], { stopped: stopped === 'true', omitted: omitted === 'true' }).read()
    assert.equal(result.passed, Number(passed), line)
    assert.equal(result.bothFailed, Number(bothFailed), line)
    assert.equal(result.disputed, Number(disputed), line)
    assert.equal(result.incomplete, incomplete === 'true', line)
    assert.equal(result.headPassed, true, line)
  }
  assert.equal(seen.size, 64 ** 2 * 4)
  assert.equal(lines.length, 64 ** 2 * 4)
})

test('Retry.lean measured-attempt and budget contracts agree with production attribution', async () => {
  const { retryCase } = await import('./history-retry-cases.mjs')
  const lines = audit('Retry', ['untimed_valid', 'measured_only', 'budget_iff', 'remembered_not_timed', 'timer_does_not_choose_budget'])
  const seen = new Set()
  for (const line of lines) {
    const [total, discarded, budget, current, measured, valid, accepted, slow] = line.split(' ')
    const result = retryCase(Number(total), Number(discarded), Number(budget), {
      current: current === 'true', measured: measured === 'true'
    }).read()
    seen.add([total, discarded, budget, current, measured].join(' '))
    assert.equal(result !== undefined, valid === 'true', line)
    assert.equal(result?.failedAttempts.length === 1, accepted === 'true', line)
    assert.equal(Boolean(result?.slowRetry), slow === 'true', line)
    if (result) assert.deepEqual(result.failedAttempts.map(r => r.ms), accepted === 'true' ? [Number(discarded)] : [], line)
  }
  assert.equal(seen.size, 288)
  assert.equal(lines.length, 288)
})

test('Promotion.lean requires all tagged/exact records and matching integrities in the public pin reader', async () => {
  const { publishedPin } = await import('../../../../apps/site/scripts/public-install.mjs')
  const names = ['smithers-ci', '@smthrs/cli', 'smthrs']
  const lines = audit('Promotion', ['promotion_iff', 'missing_exact', 'integrity_required'])
  const seen = new Set()
  for (const line of lines) {
    const [maskText, expected] = line.split(' ')
    const mask = Number(maskText)
    seen.add(mask)
    const good = bit => Boolean(mask & 2 ** bit)
    let promoted = false
    try {
      promoted = await publishedPin('1.0.0-rc.1', async url => {
        const [name, tag] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent)
        const index = names.indexOf(name)
        assert.ok(index >= 0)
        const valid = good(index + (tag === 'latest' ? 0 : 3))
        return Response.json({ name: valid ? name : 'wrong', version: '1.0.0',
          bin: name === 'smithers-ci' ? { 'smithers-ci': 'ci' } : { smthrs: 'cli', smithers: 'cli' },
          dependencies: { '@smthrs/cli': '1.0.0' },
          dist: { integrity: tag === 'latest' || good(index + 6) ? 'sha512-matching' : 'sha512-other' } })
      }) === '1.0.0'
    } catch {}
    assert.equal(promoted, expected === 'true', line)
  }
  assert.equal(seen.size, 512)
  assert.equal(lines.length, 512)
})

test('Queue.lean minute bounds agree with production cancellation timing evidence', async () => {
  const { queueCase } = await import('./history-queue-cases.mjs')
  const lines = audit('Queue', ['bucket_sound', 'earlier_minute_rejected', 'later_uncertainty_preserves'])
  const seen = new Set()
  for (const line of lines) {
    const [first, possible, expected] = line.split(' ')
    seen.add(line)
    assert.equal((await queueCase(Number(first), Number(possible))).claimed, expected === 'true', line)
  }
  assert.equal(lines.length, 64)
  assert.equal(seen.size, 64)
})
