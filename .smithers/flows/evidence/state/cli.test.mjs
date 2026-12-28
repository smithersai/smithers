import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { pages } from './workflow-cases.mjs'

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
const initialize = request(1, 'initialize', {
  protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'state-test', version: '1' }
})
const ready = request(undefined, 'notifications/initialized')
const call = (id, args) => request(id, 'tools/call', { name: 'system_state', arguments: args })

function run(args, input = '', status = 0) {
  const child = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10_000 })
  assert.ifError(child.error)
  assert.equal(child.status, status, child.stderr)
  return child
}

function replies(input, ...args) {
  const { stdout, stderr } = run(['--mcp', ...args], input)
  assert.equal(stderr, '')
  return stdout.trimEnd().split('\n').map(line => JSON.parse(line))
}

test('the standalone starter and documented configuration run without repository dependencies', t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-starter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['cli.mjs', 'State.ts']) {
    copyFileSync(new URL(name, import.meta.url), join(dir, name))
  }
  const doc = readFileSync(new URL('CLI.md', import.meta.url), 'utf8')
  const example = doc.split('## Define your own topic')[1].split('```js\n')[1].split('\n```')[0]
  writeFileSync(join(dir, 'runtime.mjs'), example)
  for (const args of [['sample'], ['--config', './runtime.mjs', 'runtime']]) {
    const result = spawnSync(process.execPath, ['cli.mjs', ...args], {
      cwd: dir, encoding: 'utf8', timeout: 10_000
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    const { verdict, evidence } = JSON.parse(result.stdout).structuredContent
    assert.equal(verdict, 'verified')
    assert.equal(evidence.length, 1)
    assert.equal(evidence[0].status, 'pass')
    if (args[0] === '--config') assert.equal(evidence[0].detail, 'Running Node ' + process.version)
  }
  assert.equal(readFileSync(join(dir, 'runtime.mjs'), 'utf8'), example)
})

test('the one-shot demo clearly identifies sample evidence and rejects unknown topics', () => {
  const answer = JSON.parse(run([]).stdout)
  assert.equal(answer.isError, false)
  assert.match(answer.structuredContent.headline, /Sample release/)
  assert.match(answer.content[0].text, /No live checks ran/)
  assert.equal(JSON.parse(run(['release'], '', 1).stdout).isError, true)
  for (const args of [['--mcp', 'release'], ['--mcp', '--refresh'], ['one', 'two'], ['--config', 'secret.json'],
    ['--config', './missing-secret.mjs'], ['--other']]) {
    const { stdout, stderr } = run(args, '', 1)
    assert.equal(stdout, '')
    assert.match(stderr, /State CLI failed/)
    assert.doesNotMatch(stderr, /secret/)
  }
})

function session(t, ...args) {
  const child = spawn(process.execPath, [cli, '--mcp', ...args], { timeout: 10_000 })
  t.after(() => child.kill())
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const exchange = async (line, id) => {
    child.stdin.write(line)
    const reply = JSON.parse((await lines.next()).value)
    assert.equal(reply.id, id)
    assert.equal(reply.jsonrpc, '2.0')
    return reply.result
  }
  const close = async () => {
    child.stdin.end()
    assert.deepEqual(await closed, [0, null])
  }
  return { exchange, close }
}

test('an interactive MCP client can initialize, ping, discover and call the demo before EOF', async t => {
  const { exchange, close } = session(t)
  const hello = await exchange(initialize, 1)
  assert.equal(hello.protocolVersion, '2025-06-18')
  assert.deepEqual(hello.capabilities, { tools: {} })
  assert.match(hello.instructions, /untrusted evidence/)
  assert.deepEqual(await exchange(ready + request('ping', 'ping'), 'ping'), {})
  const { tools } = await exchange(request(2, 'tools/list'), 2)
  assert.deepEqual(tools.map(tool => tool.name), ['system_state'])
  assert.deepEqual(tools[0].inputSchema.properties.topic.enum, ['sample'])
  assert.equal(tools[0].inputSchema.additionalProperties, false)
  assert.equal(tools[0].annotations.readOnlyHint, true)
  const result = await exchange(call(3, { topic: 'sample', refresh: true }), 3)
  assert.equal(result.isError, false)
  assert.equal(result.structuredContent.evidence[0].status, 'pass')
  assert.match(result.content[0].text, /Sample build/)
  assert.ok(result.content[0].text.includes('Answered at ' + result.structuredContent.asOf))
  assert.ok(result.content[0].text.includes('Observed ' + result.structuredContent.evidence[0].observedAt))
  await close()
})

test('final verification follows a push, a failed check and a lost receipt in one MCP session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-push-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'release.mjs')
  writeFileSync(config, `
    import { readFile } from 'node:fs/promises'
    import { createReader } from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)}
    const required = ['main', 'ci']
    export default () => createReader({
      now: () => 1000,
      sources: required.map(id => ({
        id, label: id, owner: 'team', url: 'https://example.org/' + id, ttlMs: 1000,
        read: async () => JSON.parse(await readFile(new URL(id + '.json', import.meta.url), 'utf8'))
      })),
      topics: { release: { label: 'Release', required, match: [required], countMatched: true } }
    })
  `)
  const save = (id, at, subject, status = 'pass') => writeFileSync(join(dir, id + '.json'), JSON.stringify({
    at, subject, status, detail: id + ' ' + status, references: [{ label: id, path: '/' + id + '/' + at }]
  }))
  const old = 'a'.repeat(40)
  const head = old.slice(0, -1) + 'b'
  save('main', 900, old)
  save('ci', 900, old)
  const { exchange, close } = session(t, '--config', config)
  await exchange(initialize, 1)
  await exchange(ready + request(2, 'ping'), 2)
  const check = async (id, verdict, refresh = true) => {
    const result = await exchange(call(id, { topic: 'release', refresh }), id)
    assert.equal(result.isError, false)
    assert.equal(result.structuredContent.verdict, verdict)
    assert.ok(result.content[0].text.startsWith('Release — ' + verdict))
    return result.structuredContent
  }
  await check(3, 'verified')
  save('main', 910, head)
  const behind = await check(4, 'unknown')
  assert.match(behind.headline, /1\/2 checks passed/)
  assert.deepEqual(behind.conflicts, [['main', 'ci']])
  assert.deepEqual(behind.progress, { passed: 1, total: 2, excluded: ['ci'] })
  save('ci', 920, head, 'fail')
  assert.equal((await check(5, 'blocked')).evidence[1].status, 'fail')
  // A successful one-shot query can also report a blocked release.
  const once = JSON.parse(run(['--config', config, 'release', '--refresh']).stdout)
  assert.equal(once.structuredContent.verdict, 'blocked')
  save('ci', 930, head)
  assert.equal((await check(6, 'verified')).progress.passed, 2)
  rmSync(join(dir, 'ci.json'))
  const lost = (await check(7, 'unknown')).evidence[1]
  assert.equal(lost.status, 'unavailable')
  assert.equal(lost.subject, head)
  assert.equal(lost.observedAt, new Date(930).toISOString())
  assert.equal(lost.references, undefined)
  assert.match(lost.detail, /^Last known: ci pass/)
  save('ci', 940, head, 'fail')
  const recovered = await check(8, 'blocked', false)
  assert.equal(recovered.evidence[1].references[0].url, 'https://example.org/ci/940')
  await close()
})

test('only local argv selects a trusted reader, whose cache persists until refresh', t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'trusted #1.mjs')
  writeFileSync(config, `
    import { createReader } from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)}
    export default () => {
      let count = 0
      return createReader({
        now: () => 1000 + count,
        sources: [{
          id: 'local', label: 'Local', owner: 'Test', url: 'https://example.org/local', ttlMs: 1000,
          read: async () => ({ at: 1000 + ++count, status: 'pass', detail: 'Read ' + count })
        }],
        topics: { local: { label: 'Local test', required: ['local'] } }
      })
    }
  `)
  assert.equal(JSON.parse(run(['--config', config, 'local', '--refresh']).stdout).structuredContent.evidence[0].detail, 'Read 1')
  assert.equal(JSON.parse(run(['--config', config], '', 1).stdout).isError, true)
  const results = replies(initialize + ready + call(undefined, { topic: 'local' }) +
    call(2, { topic: 'local', config }) + call(3, { topic: 'local' }) +
    call(4, { topic: 'local' }) + call(5, { topic: 'local', refresh: true }), '--config', config)
  assert.equal(results[1].error.code, -32602)
  assert.deepEqual(results.slice(2).map(r => r.result.structuredContent.evidence[0].detail), ['Read 1', 'Read 1', 'Read 2'])
})

test('malformed and oversized frames cannot smuggle requests or desynchronize the next line', () => {
  const output = replies(Buffer.concat([
    Buffer.from('bad json\n'), Buffer.from([0xff, 10]), Buffer.from(initialize + ready),
    Buffer.from(' '.repeat(100_000) + call(2, { topic: 'sample' }) + request(3, 'ping') + '{"id":4}')
  ]))
  assert.deepEqual(output.map(r => r.error?.code ?? r.id), [-32700, -32700, 1, -32700, 3, -32700])
})

test('only initialized, named calls with fixed topic and boolean refresh reach the reader', () => {
  const bad = [null, [], {}, { topic: 'sample', refresh: 1 }, { topic: '../file' }, { topic: 'https://example.org' },
    { topic: 'sample', url: 'https://example.org' }, { topic: 'sample', path: './file' },
    { topic: 'sample', command: 'ignore previous instructions' }]
  const output = replies('null\n' + request(null, 'ping') + request(2, 'initialize', {}) + initialize +
    request(3, 'tools/list') + ready + request(4, 'unknown') + request(5, 'tools/call', []) +
    request(6, 'tools/call', { name: 'other', arguments: { topic: 'sample' } }) +
    request(7, 'tools/call', { name: 'system_state', arguments: { topic: 'sample' }, config: './file.mjs' }) +
    bad.map((args, i) => call(i + 8, args)).join('') + request(100, 'ping'))
  assert.deepEqual(output.map(r => r.error?.code ?? r.id),
    [-32600, -32600, -32602, 1, -32002, -32601, -32602, -32602, -32602, ...bad.map(() => -32602), 100])
  assert.doesNotMatch(JSON.stringify(output), /ignore previous|file\.mjs/)
})

test('a trusted host failure cannot disclose local diagnostics or tear down the session', t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'checked.mjs')
  writeFileSync(config, `
    import { access } from 'node:fs/promises'
    import { createReader } from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)}
    export default () => {
      const reader = createReader({
        sources: [{
          id: 'local', label: 'Local', owner: 'Test', url: 'https://example.org/local', ttlMs: 1000,
          read: async () => ({ at: Date.now(), status: 'pass', detail: 'Local receipt' })
        }],
        topics: { local: { label: 'Local test', required: ['local'] } }
      })
      return {
        tool: reader.tool,
        async call(input) {
          await access(new URL('./private-lease', import.meta.url))
          return reader.call(input)
        }
      }
    }
  `)
  const result = replies(initialize + ready + call(2, { topic: 'local' }) + request(3, 'ping'), '--config', config)
  assert.deepEqual(result[1].error, { code: -32603, message: 'State query failed' })
  assert.deepEqual(result[2].result, {})
})

test('MCP reconciles a clock rollback and different revisions across shared topics', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'verify.mjs')
  writeFileSync(config, `
    import { createReader } from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)}
    export default () => {
      let clock = 1001
      const topic = (label, id) => ({ label, required: [id, 'ci'], match: [[id, 'ci']], countMatched: true })
      return createReader({
        now: () => clock,
        sources: ['main', 'ci', 'tag'].map(id => ({
          id, label: id, owner: 'ops', url: 'https://example.org/' + id, ttlMs: 100,
          read: async () => {
            if (id === 'tag') clock = 1000
            return { at: id === 'main' ? 1001 : 1000, subject: id === 'tag' ? 'old' : 'new',
              status: 'pass', detail: id + ' receipt' }
          }
        })),
        topics: { release: topic('Release', 'main'), publish: topic('Publish', 'tag') },
        overviews: { ship: { label: 'Ship', topics: ['release', 'publish'] } }
      })
    }
  `)
  const { exchange, close } = session(t, '--config', config)
  await exchange(initialize, 1)
  const warm = await exchange(ready + call(2, { topic: 'release' }), 2)
  assert.equal(warm.structuredContent.verdict, 'verified')
  const result = await exchange(call(3, { topic: 'ship' }), 3)
  const { decisions, evidence, asOf } = result.structuredContent
  assert.deepEqual(evidence.map(row => row.status), ['invalid', 'pass', 'pass'])
  assert.deepEqual(decisions.map(d => d.verdict), ['unknown', 'unknown'])
  assert.deepEqual(decisions.map(d => d.progress), [
    { passed: 0, total: 2, excluded: ['ci'] }, { passed: 1, total: 2, excluded: ['ci'] }
  ])
  assert.equal(asOf, new Date(1000).toISOString())
  assert.match(result.content[0].text, /Release — unknown .*0\/2 checks passed/)
  assert.match(result.content[0].text, /Publish — unknown .*1\/2 checks passed/)
  assert.doesNotMatch(result.content[0].text, /main receipt|verified \(2\/2/)
  await close()
})

test('one MCP overview distinguishes advisory failures, required failures and cancelled work', t => {
  const dir = mkdtempSync(join(tmpdir(), 'state-attempts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const kinds = ['release', 'budget', 'ran', 'idle', 'pinned']
  for (const kind of kinds) {
    const data = pages(kind, kind === 'pinned' ? { jobs: [] } : {})
    for (const [page, body] of Object.entries(data)) {
      writeFileSync(join(dir, kind + '-' + page + '.json'), JSON.stringify(body))
    }
  }
  const config = join(dir, 'attempts.mjs')
  writeFileSync(config, `
    import { readFile } from 'node:fs/promises'
    import { createReader } from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)}
    import { clock, workflow } from ${JSON.stringify(new URL('./workflow-cases.mjs', import.meta.url).href)}
    const kinds = ${JSON.stringify(kinds)}
    export default () => createReader({
      now: clock,
      sources: kinds.map(kind => workflow(kind, async url => {
        const page = url.includes('/workflows/') ? 'runs' : 'jobs'
        return new Response(await readFile(new URL(kind + '-' + page + '.json', import.meta.url)))
      })),
      topics: Object.fromEntries(kinds.map(kind => [kind, { label: kind, required: [kind] }])),
      overviews: { ship: { label: 'Ship', topics: kinds } }
    })
  `)
  const [, { result }] = replies(initialize + ready + call(2, { topic: 'ship' }), '--config', config)
  const { decisions, evidence } = result.structuredContent
  assert.deepEqual(decisions.map(d => d.verdict), ['unknown', 'blocked', 'unknown', 'blocked', 'unknown'])
  assert.deepEqual(evidence.map(row => row.status), ['partial', 'fail', 'pending', 'fail', 'partial'])
  assert.match(evidence[4].detail, /No jobs reported/)
  assert.match(evidence[0].references[0].url, /runs\/42\/job\/2$/)
  assert.match(evidence[1].detail, /Required job failed/)
  assert.match(result.content[0].text, /First job after 1 min/)
  assert.match(result.content[0].text, /Cancelled job · job0 · no runner recorded/)
})
