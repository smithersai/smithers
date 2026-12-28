// Compile and run the Lean reference independently of Vitest.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Elan otherwise searches different directory ancestors for each subprocess.
process.env.ELAN_TOOLCHAIN = 'leanprover/lean4:v4.32.0'
const version = execFileSync('lean', ['--version'], { encoding: 'utf8' }).trim()
if (!/^Lean \(version 4\.32\.0(?:,|\))/.test(version)) throw new Error(`Expected leanprover/lean4:v4.32.0; got ${version}`)
console.log(version)

const directory = dirname(fileURLToPath(import.meta.url))
const pin = readFileSync(join(directory, 'lean-toolchain'), 'utf8').trim()
if (pin !== 'leanprover/lean4:v4.32.0') throw new Error(`Unexpected Lean toolchain pin: ${pin}`)
const build = mkdtempSync(join(tmpdir(), 'history-4438-'))
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit', cwd: build })
try {
  const source = join(directory, 'Retention.lean')
  const prefix = execFileSync('lean', ['--print-prefix'], { encoding: 'utf8' }).trim()
  const library = join(prefix, 'lib', 'lean')
  // Lean kernel checks the file as part of C compilation; no downloaded packages.
  const audit = execFileSync('lean', ['-R', directory, '-c', join(build, 'retention.c'), source], { encoding: 'utf8', cwd: build })
  const lines = audit.trim().split('\n')
  if (lines.length !== 16) throw new Error(`Expected 16 theorem axiom receipts; got ${audit}`)
  const theorems = ['trim_bounds', 'trim_identity', 'trim_suffix', 'retain_suffix', 'retain_bounds', 'gap_clears', 'gap_monotone', 'stale_cannot_resurrect', 'current_can_recover', 'replay_append_order', 'replay_append_count', 'page_reconstruction', 'abort_retry', 'duplicate_commit', 'fresh_commit', 'transaction_preserves_unique']
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith(`'RunHistory.${theorems[index]}' `)) throw new Error(`Unexpected theorem receipt: ${line}`)
    if (line.includes('does not depend on any axioms')) continue
    const axioms = line.match(/depends on axioms: \[(.*)\]/)?.[1].split(', ').filter(Boolean)
    if (!axioms || axioms.some(name => !['propext', 'Classical.choice', 'Quot.sound'].includes(name)))
      throw new Error(`Unexpected proof dependency: ${line}`)
  }
  console.log(audit.trim())
  run('leanc', ['-c', join(build, 'retention.c'), '-o', join(build, 'retention.o')])
  // Dynamic linking keeps the entire isolated build well below the disk budget.
  const executable = join(build, 'retention-reference')
  // Lean 4.32's Linux driver consumes -leanshared without linking the Lean
  // runtime. Name the shared libraries shipped with the pinned toolchain.
  const object = join(build, 'retention.o')
  const inputs = process.platform === 'linux'
    ? [object, '-lInit_shared', '-lleanshared_1', '-lleanshared_2', '-lleanshared']
    : ['-leanshared', object]
  run('leanc', [...inputs, `-Wl,-rpath,${library}`, '-o', executable])
  // The production history code imports .vibe modules. Resolve the loader
  // from the package because the reference process starts in a temporary tree.
  run(process.execPath, [
    '--import', import.meta.resolve('vibelang/register'),
    '--experimental-strip-types', join(directory, 'check.mjs'), executable
  ])
} finally {
  rmSync(build, { recursive: true, force: true })
}
