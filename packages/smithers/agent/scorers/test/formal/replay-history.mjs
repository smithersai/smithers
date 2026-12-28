// Explicit negative-control runner. The supplied canonical parent is never edited.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'
const root = fileURLToPath(new URL('../../', import.meta.url))
const parent = resolve(process.argv[2] ?? (() => { throw Error('Pass canonical parent directory containing Checks.ts and Scorers.ts') })())
const scratch = mkdtempSync(join(root, '.history-replay-'))
try {
  cpSync(join(root, 'src'), join(scratch, 'src'), { recursive: true })
  for (const name of ['Checks.ts', 'Scorers.ts']) cpSync(join(parent, name), join(scratch, 'src', name))
  cpSync(join(root, 'test/HistoryEc7740.test.ts'), join(scratch, 'test/HistoryEc7740.test.ts'))
  writeFileSync(join(scratch, 'vitest.config.mjs'), 'export default {test:{include:["test/HistoryEc7740.test.ts"],testTimeout:30000}}')
  const report = join(scratch, 'results.json')
  const result = spawnSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', scratch,
    '--config', join(scratch, 'vitest.config.mjs'), '--configLoader', 'native', '--maxWorkers', '1', '--reporter', 'json', '--outputFile', report],
    { cwd: root, encoding: 'utf8', timeout: 60000 })
  assert.equal(result.error, undefined, String(result.error))
  const receipt = JSON.parse(readFileSync(report, 'utf8'))
  assert.equal(result.status, 1, result.stderr)
  assert.equal(receipt.numFailedTests, 4, JSON.stringify(receipt))
  assert.equal(receipt.numPassedTests, 0)
  for (const suite of receipt.testResults) for (const test of suite.assertionResults) {
    assert.equal(test.status, 'failed')
    assert.ok(test.failureMessages.some((message) => /expected [\s\S]* to (?:be|match)/.test(stripVTControlCharacters(message))), JSON.stringify(test.failureMessages))
    const diagnostic = stripVTControlCharacters(test.failureMessages[0]).split('\n')[0]
    console.log(`PRE-FIX FAIL: ${test.fullName}\n  ${diagnostic}`)
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
