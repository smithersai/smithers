import assert from 'node:assert/strict'
import { createReader } from './State.ts'

// Warm the shared rows, then move the clock while the overview is waiting for
// its other topic. Both views must use the final time even on cache hits.
export async function decisionAt(rows, at, ttlMs) {
  let clock = Math.max(at, ...rows.map(row => row.at))
  const required = ['main', 'ci']
  const reader = createReader({
    now: () => clock,
    sources: [...required, 'peer'].map((id, i) => ({
      id, label: id, owner: 'ops', url: 'https://example.org/' + id, ttlMs,
      read: async () => id === 'peer' ? { at, detail: 'peer', status: 'pass' } : rows[i]
    })),
    topics: {
      release: { label: 'Release', required, match: [required], countMatched: true },
      peer: { label: 'Peer', required: ['peer'] }
    },
    overviews: { ship: { label: 'Ship', topics: ['release', 'peer'] } }
  })
  const warm = await reader.call({ topic: 'release' })
  assert.equal(warm.isError, false)
  const pending = reader.call({ topic: 'ship' })
  clock = at
  const { isError, structuredContent: data } = await pending
  assert.equal(isError, false)
  assert.equal(data.asOf, new Date(at).toISOString())
  return data.decisions[0]
}

const states = ['pass', 'fail', 'pending', 'partial']
const subjects = [undefined, 'a'.repeat(40), 'a'.repeat(39) + 'b']
export const rowAt = (at, state, id) => ({ at, detail: 'ready', status: states[state], subject: subjects[id] })
