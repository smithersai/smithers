import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pages, workflow } from './workflow-cases.mjs'
import { decisionAt, rowAt } from './decision-cases.mjs'

function audit(model, proofs) {
  const run = (...args) => execFileSync(process.env.LEAN || 'lean', args, {
    cwd: import.meta.dirname, encoding: 'utf8', timeout: 120_000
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
