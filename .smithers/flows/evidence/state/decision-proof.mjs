import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decisionAt, rowAt } from './decision-cases.mjs'

test('the reader agrees with every boundary pair emitted by Decision.lean', async () => {
  const run = (...args) => execFileSync(process.env.LEAN || 'lean', args, {
    cwd: import.meta.dirname, encoding: 'utf8', timeout: 120_000
  })
  const version = readFileSync(new URL('./lean-toolchain', import.meta.url), 'utf8').trim().split(':v')[1]
  assert.ok(run('--version').includes('version ' + version + ','))
  const lines = run('-DwarningAsError=true', '--run', 'Decision.lean').trim().split('\n')
  for (const name of ['fresh_window', 'progress_spec', 'rollback', 'full_count', 'verified_iff_full']) {
    const line = lines.shift()
    const prefix = "'Decision." + name + "' "
    assert.ok(line.startsWith(prefix), line)
    if (line === prefix + 'does not depend on any axioms') continue
    const used = line.slice(prefix.length).match(/^depends on axioms: \[(.+)\]$/)?.[1].split(', ')
    assert.ok(used?.every(item => ['propext', 'Classical.choice', 'Quot.sound'].includes(item)), line)
  }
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
