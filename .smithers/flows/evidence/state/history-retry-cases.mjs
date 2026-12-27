import { workspaceResults } from './WorkspaceResults.ts'
export const reason = 'it passed, but failed when confined to its declared inputs'
export function retryCase(total, discarded, budget, { current = true, measured = true, status = 'ran' } = {}) {
  const key = 'a'.repeat(64)
  const row = { label: '//pkg:test', status, durationMs: total, discardedTestKey: key,
    notStored: current ? reason : reason + ', on an earlier run',
    ...(measured ? { parts: { ms: { failedConfinement: discarded } } } : {}) }
  const shard = { index: 0, report: { version: 1, ok: status !== 'failed', shard: { index: 0, count: 1 },
    results: [row], counts: { hit: Number(status === 'hit'), ran: Number(status === 'ran'), failed: Number(status === 'failed'), skipped: Number(status === 'skipped') } } }
  const options = { budgetMs: budget, testFiles: new Map([['pkg', new Map([[key, 'test/Retry.test.ts']])]]) }
  return { row, read: () => workspaceResults(1, [shard], new Map(), options) }
}
