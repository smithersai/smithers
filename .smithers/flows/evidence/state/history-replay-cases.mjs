import { replayResults } from './WorkspaceResults.ts'

export function replayCase(states, { stopped = false, omitted = false } = {}) {
  const history = Array.from({ length: states.length + 1 }, (_, i) => (i + 1).toString(16).padStart(40, '0'))
  const scope = { repository: 'example/team', job: 'ci.yml:build', history }
  const jobs = { total: 1, replayed: 1 }
  const run = (fail, skip = false) => ({ ok: !fail,
    counts: { hit: 0, ran: 3 - Number(fail) - Number(skip), failed: Number(fail), skipped: Number(skip) }, wallMs: 10 })
  const report = { version: 1, repository: scope.repository, jobs, flaky: 0,
    mismatches: states.filter(s => s & 16).length,
    firstRun: { commit: history[0], baselineMs: 10, normalMs: 10 },
    asked: { jobs: [scope.job], needed: [], notAsked: 0 },
    ...(stopped ? { stopped: 'disk budget' } : {}), ...(omitted ? { notReplayed: ['omitted step'] } : {}),
    commits: states.map((state, i) => ({ commit: history[i + 1], jobs,
      baseline: run(Boolean(state & 1), Boolean(state & 4)),
      normal: run(Boolean(state & 2), Boolean(state & 8)),
      ...(state & 32 ? { notReplayed: ['omitted step'] } : {}),
      mismatches: state & 16 ? [{ reason: 'private mismatch' }] : [] })) }
  return { scope, report, read: () => replayResults(scope, report) }
}
