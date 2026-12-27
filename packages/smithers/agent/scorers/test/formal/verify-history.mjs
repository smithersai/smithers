import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../../', import.meta.url))
const lean = process.env.LEAN || 'lean'
// Use the same pin as the workflow evidence gate, including with an elan shim.
const cwd = join(root, '../../../../.smithers/flows/evidence/state')
const pin = readFileSync(join(cwd, 'lean-toolchain'), 'utf8').trim()
const version = execFileSync(lean, ['--version'], {cwd, encoding:'utf8', timeout:30000})
assert.equal(`leanprover/lean4:v${version.match(/version ([^,]+)/)?.[1]}`, pin)
const vectors = execFileSync(lean, ['--run', fileURLToPath(new URL('./History.lean', import.meta.url))], {
  cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024
}).trim()
JSON.parse(vectors)
console.log('Lean kernel check passed; executing emitted vectors against production.')
const scratch = mkdtempSync(join(tmpdir(), 'scorers-proof-'))
try {
  const model = readFileSync(new URL('./History.lean', import.meta.url), 'utf8')
  const names = [...model.matchAll(/^theorem (\w+)/gm)].map(match => match[1])
  assert.equal(names.length, 17)
  const audit = join(scratch, 'Audit.lean')
  writeFileSync(audit, [model, ...names.map(name => `#print axioms ${name}`)].join('\n'))
  const output = execFileSync(lean, [audit], { cwd, encoding: 'utf8', timeout: 120000 })
  const records = [...output.matchAll(/'([^']+)' (?:does not depend on any axioms|depends on axioms: \[([^\]]*)\])/g)]
  assert.deepEqual(records.map(record => record[1]), names)
  const allowed = new Set(['propext', 'Classical.choice', 'Quot.sound'])
  for (const [,name,axioms] of records) {
    for (const axiom of (axioms ?? '').split(',').map(x => x.trim()).filter(Boolean)) {
      assert.ok(allowed.has(axiom), `${name} depends on ${axiom}`)
    }
  }
  const config = join(scratch, 'vitest.config.mjs')
  writeFileSync(config, 'export default ' + JSON.stringify({ root, cacheDir: join(scratch, 'cache'), test: { include: ['test/HistoryProofBridge.test.ts'], testTimeout: 30000 } }))
  execFileSync(process.execPath, [fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url)),
    'run', '--config', config, '--configLoader', 'native', '--maxWorkers', '1',
    'test/HistoryProofBridge.test.ts'], {
    cwd: root, stdio: 'inherit', timeout: 60000,
    env: { ...process.env, SMITHERS_HISTORY_PROOF_VECTORS: vectors }
  })
} finally { rmSync(scratch, { recursive: true, force: true }) }
