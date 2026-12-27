import { clock, pages, workflow } from './workflow-cases.mjs'
export async function queueCase(first, possible, { reverse = false, attempt = 1, complete = true } = {}) {
  const data = pages('ran', { first, observed: first, attempt, jobs: ['success', 'cancelled'] })
  const stamp = seconds => new Date(clock() - (600 - seconds) * 1000).toISOString().replace('.000Z', 'Z')
  Object.assign(data.jobs.jobs[1], { steps: [], created_at: stamp(possible), started_at: stamp(possible), runner_id: 0, runner_name: '' })
  if (reverse) data.jobs.jobs.reverse()
  if (!complete) data.jobs.total_count = 51
  const source = workflow('ran', async url => Response.json(url.includes('/workflows/') ? data.runs : data.jobs))
  const row = await source.read(new AbortController().signal)
  return { row, claimed: Boolean(row.references?.some(ref => ref.label.includes('First job after'))) }
}
