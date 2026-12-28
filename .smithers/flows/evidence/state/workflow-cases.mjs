import { githubWorkflow } from './Sources.ts'

export const clock = () => Date.UTC(2026, 0, 1, 0, 10)
const stamp = seconds => new Date(clock() - (600 - seconds) * 1000).toISOString().replace('.000Z', 'Z')

// Each saved page represents one API response. Never mix attempts, even when
// the workflow and commit are unchanged.
export function pages(kind, { attempt = 1, first = 100, observed = 101, jobs, age = 600 } = {}) {
  const release = kind === 'release'
  const green = release || kind === 'pinned'
  const run = {
    id: 42, run_attempt: attempt, head_sha: 'b'.repeat(40), head_branch: 'main',
    repository: { full_name: 'example/team' }, head_repository: { full_name: 'example/team' },
    path: '.github/workflows/ci.yml',
    event: release ? 'workflow_dispatch' : 'push', created_at: stamp(600 - age),
    status: green || kind === 'idle' ? 'completed' : 'in_progress',
    conclusion: green ? 'success' : kind === 'idle' ? 'failure' : null
  }
  const outcomes = jobs ?? (green ? ['success', 'failure']
    : kind === 'budget' ? ['failure', 'in_progress'] : ['cancelled'])
  const rows = outcomes.map((outcome, i) => ({
    id: i + 1, run_id: 42, run_attempt: attempt, head_sha: run.head_sha, name: 'job' + i,
    status: outcome === 'in_progress' ? outcome : 'completed',
    conclusion: outcome === 'in_progress' ? null : outcome,
    created_at: run.created_at, started_at: stamp(first),
    completed_at: outcome === 'in_progress' ? null : stamp(500),
    steps: kind === 'ran' ? [{ status: 'completed', conclusion: 'success', started_at: stamp(observed) }] : [],
    ...(kind === 'idle' ? { runner_id: 0, runner_name: '' } : {})
  }))
  return { runs: { total_count: 1, workflow_runs: [run] }, jobs: { total_count: rows.length, jobs: rows } }
}

export function workflow(kind, get) {
  return githubWorkflow({ id: kind, label: kind, owner: 'ops', ttlMs: 1000 }, get, {
    repository: 'example/team', branch: 'main', file: 'ci.yml',
    event: kind === 'release' ? 'workflow_dispatch' : 'push', jobs: ['job0', 'job1'],
    ...(kind === 'pinned' ? { headSha: 'b'.repeat(40) } : {}),
    ...(kind === 'budget' ? { requiredJobs: ['job0', 'job1'], budgetSeconds: 601 } : {})
  }, clock)
}
