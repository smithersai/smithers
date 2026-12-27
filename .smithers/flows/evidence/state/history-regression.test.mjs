import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { npmManifest, npmRollout } from './Sources.ts'
import { publishedPin } from '../../../../apps/site/scripts/public-install.mjs'
import { live } from '../../../../apps/ci-site/ops/cloud-health.mjs'

const names = ['smithers-ci', '@smthrs/cli', 'smthrs']
const pin = '1.0.0'
const pkg = name => ({ name, version: pin, bin: name === 'smithers-ci' ? { 'smithers-ci': 'bin/ci' } : { smthrs: 'bin/cli', smithers: 'bin/cli' }, dependencies: { '@smthrs/cli': pin }, dist: { integrity: 'sha512-' + name } })
const about = { id: 'registry', label: 'Registry', owner: 'ops', ttlMs: 60000, url: 'https://example.org/release' }

// be44ad8f6d9b1d240cae52b853cf06a5bb6c2f42 and c69c4347df331c70d223a575af2b193bd2a97c0b.
test('generated registry declarations reject every independent identity and executable mutation', async () => {
  const values = [null, false, 0, [], {}, '', ' ', '\n', 'cli.js']
  let cases = 0
  for (const name of names) for (const value of values) for (const scalar of [false, true]) {
    const doc = pkg(name)
    doc.bin = scalar ? value : { smthrs: value, smithers: value, 'smithers-ci': value }
    const parsed = await npmManifest(Response.json(doc), name, pin)
    for (const command of ['smthrs', 'smithers', 'smithers-ci']) {
      const expected = typeof value === 'string' && value.trim().length > 0 && (!scalar || name.split('/').at(-1) === command)
      assert.equal(parsed.declares(command), expected, JSON.stringify({ name, value, scalar, command }))
      cases++
    }
  }
  assert.equal(cases, 162)
  for (const name of names) for (const field of ['name', 'version']) {
    for (const value of [null, [], {}, false, '', 'other', '2.0.0']) {
      await assert.rejects(npmManifest(Response.json({ ...pkg(name), [field]: value }), name, pin))
    }
  }
})

test('generated tagged/exact release mutations cannot advance public install commands', async () => {
  let checks = 0
  for (const target of names) for (const record of ['latest', pin]) for (const field of ['name', 'version', 'bin', 'dependencies', 'dist']) {
    // The CLI package itself does not have to depend on itself.
    if (target === '@smthrs/cli' && field === 'dependencies') continue
    let changed = 0
    const get = async url => {
      const [name, tag] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent)
      const doc = pkg(name)
      if (name === target && tag === record) {
        changed++
        doc[field] = field === 'name' ? 'alias' : field === 'version' ? '2.0.0' : {}
      }
      return Response.json(doc)
    }
    await assert.rejects(publishedPin('1.0.0-rc.1', get), `${target}@${record}:${field}`)
    assert.ok(changed > 0)
    checks++
  }
  assert.equal(checks, 28)
  assert.equal(await publishedPin('1.0.0-rc.1', async url => Response.json(pkg(decodeURIComponent(new URL(url).pathname.split('/')[1])))), pin)
})

async function loopback(t, respond) {
  const server = createServer(respond)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  return `http://127.0.0.1:${server.address().port}`
}

// b0c52d0ccd97106a6ffe1d7b4d2a552e6c6c28fe; real fetch, including followed redirects.
test('Cloud route identity survives real HTTP status/header/body combinations', async t => {
  const base = await loopback(t, (req, res) => {
    const u = new URL(req.url, 'http://local')
    if (u.pathname === '/redirect') { res.writeHead(302, { location: '/?status=200&hub=0&cache=0' }); res.end(); return }
    res.writeHead(Number(u.searchParams.get('status')), { 'content-type': 'application/json', ...(u.searchParams.get('cache') === '1' ? { 'smithers-cache-contract': 'result-only-v1' } : {}) })
    res.end(JSON.stringify({ ok: true, ...(u.searchParams.get('hub') === '1' ? { service: 'smithers-sh' } : {}) }))
  })
  for (const status of [200, 206, 404, 500]) for (const hub of [0, 1]) for (const cache of [0, 1]) {
    const result = await live('cloudApi', async () => {
      const response = await fetch(`${base}/?status=${status}&hub=${hub}&cache=${cache}`)
      return { status: response.status, data: await response.json(), cacheContract: response.headers.get('smithers-cache-contract') }
    })
    assert.equal(result.ok, status === 200 && !hub && !cache)
  }
  await assert.rejects(fetch(base + '/redirect', { redirect: 'error' }))
  const redirected = await fetch(base + '/redirect')
  assert.equal(redirected.redirected, true)
  await assert.rejects(npmManifest(redirected, 'smthrs', pin), /Incomplete/)
})

async function child(args, input) {
  const process = spawn(globalThis.process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 })
  let stdout = '', stderr = ''
  process.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  process.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const closed = once(process, 'close')
  process.stdin.end(input)
  const [code] = await closed
  assert.equal(code, 0, stderr)
  return stdout.trim().split('\n').map(JSON.parse)
}

test('real CLI and MCP expose redirected, wrong-identity and missing-command registry evidence', async t => {
  let mode = 'good', hits = 0
  const base = await loopback(t, (req, res) => {
    hits++
    if (mode === 'redirect' && req.url !== '/final') { res.writeHead(302, { location: '/final' }); res.end(); return }
    const doc = pkg('smthrs')
    if (mode === 'identity') doc.name = 'other'
    if (mode === 'command') delete doc.bin.smithers
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(doc))
  })
  const dir = mkdtempSync(join(tmpdir(), 'evidence-history-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'reader.mjs')
  writeFileSync(config, `import {createReader} from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)};
import {npmCommand} from ${JSON.stringify(new URL('./Sources.ts', import.meta.url).href)};
export default () => createReader({sources:[npmCommand(${JSON.stringify(about)}, (_url,signal)=>fetch(${JSON.stringify(base)}, {signal}), 'smthrs',['smthrs','smithers'],'1.0.0')],topics:{release:{label:'Release',required:['registry']}}});`)
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
  for (mode of ['good', 'identity', 'command', 'redirect']) {
    const expected = mode === 'good' ? 'verified' : mode === 'command' ? 'blocked' : 'unknown'
    const [answer] = await child([cli, '--config', config, 'release'], '')
    assert.equal(answer.structuredContent.verdict, expected, mode)
    const frame = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    const replies = await child([cli, '--config', config, '--mcp'],
      frame(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'history', version: '1' } }) +
      frame(undefined, 'notifications/initialized', {}) + frame(2, 'tools/call', { name: 'system_state', arguments: { topic: 'release' } }))
    assert.equal(replies[1].result.structuredContent.verdict, expected, mode)
  }
  assert.equal(hits, 10)
})

test('maximum rollout has linear requests and bounded concurrency and latency', async () => {
  const integrity = 'sha512-' + 'A'.repeat(86) + '=='
  let active = 0, peak = 0, calls = 0
  const packages = Array.from({ length: 500 }, (_, i) => ({ name: 'pkg-' + i, integrity }))
  const source = npmRollout(about, async url => {
    calls++; peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    const name = decodeURIComponent(new URL(url).pathname.slice(1))
    return Response.json({ name, 'dist-tags': { latest: pin }, versions: { [pin]: { name, version: pin, dist: { integrity } } } })
  }, { version: pin, tag: 'latest', packages })
  const start = performance.now()
  assert.equal((await source.read(new AbortController().signal)).status, 'pass')
  assert.equal(calls, 500)
  assert.equal(peak, 6)
  assert.equal(active, 0)
  assert.ok(performance.now() - start < 3000, '500 in-memory packuments must finish within 3 seconds')
})

test('loopback Actions pages reach CLI and MCP without certifying missing or mixed attempts', async t => {
  const { pages } = await import('./workflow-cases.mjs')
  let data, mode = 'good', requests = 0
  const base = await loopback(t, (req, res) => {
    requests++
    if (mode === 'redirect' && !req.url.startsWith('/redirected')) {
      res.writeHead(302, { location: '/redirected' + req.url }); res.end(); return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url.includes('/workflows/') ? data.runs : data.jobs))
  })
  const dir = mkdtempSync(join(tmpdir(), 'workflow-http-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'workflow.mjs')
  writeFileSync(config, `import {createReader} from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)};
import {clock,workflow} from ${JSON.stringify(new URL('./workflow-cases.mjs', import.meta.url).href)};
export default () => createReader({now:clock,sources:[workflow('release',(url,signal)=>fetch(${JSON.stringify(base)}+new URL(url).pathname+new URL(url).search,{signal,redirect:'error'}))],topics:{release:{label:'Release',required:['release']}}});`)
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
  for (mode of ['good', 'failed', 'truncated', 'mixed', 'redirect']) {
    data = pages('release', { attempt: 3, jobs: Array(50).fill('success') })
    if (mode === 'failed') data.jobs.jobs[49].conclusion = 'failure'
    if (mode === 'truncated') data.jobs.total_count = 51
    if (mode === 'mixed') data.jobs.jobs[49].run_attempt = 2
    const expected = mode === 'good' ? 'verified' : 'unknown'
    const [answer] = await child([cli, '--config', config, 'release'], '')
    assert.equal(answer.structuredContent.verdict, expected, mode)
    const frame = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    const replies = await child([cli, '--config', config, '--mcp'],
      frame(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'history', version: '1' } }) +
      frame(undefined, 'notifications/initialized', {}) + frame(2, 'tools/call', { name: 'system_state', arguments: { topic: 'release' } }))
    assert.equal(replies[1].result.structuredContent.verdict, expected, mode)
    if (mode === 'failed') {
      assert.match(answer.structuredContent.evidence[0].detail, /1 failed/)
      assert.ok(answer.structuredContent.evidence[0].references.some(ref => ref.url.endsWith('/job/50')))
    }
  }
  assert.equal(requests, 18)
})

test('live loopback MCP reports a required failure while its sibling continues before deadline', async t => {
  const { pages } = await import('./workflow-cases.mjs')
  let data
  const base = await loopback(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(req.url.includes('/workflows/') ? data.runs : data.jobs))
  })
  const dir = mkdtempSync(join(tmpdir(), 'workflow-failure-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'workflow.mjs')
  writeFileSync(config, `import {createReader} from ${JSON.stringify(new URL('./State.ts', import.meta.url).href)};
import {clock,workflow} from ${JSON.stringify(new URL('./workflow-cases.mjs', import.meta.url).href)};
export default () => createReader({now:clock,sources:[workflow('budget',(url,signal)=>fetch(${JSON.stringify(base)}+new URL(url).pathname+new URL(url).search,{signal,redirect:'error'}))],topics:{release:{label:'Release',required:['budget']}}});`)
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
  const frame = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
  for (const mode of ['clean', 'completed failure', 'open failure', 'mixed attempt']) {
    data = pages('budget', { jobs: ['success', 'in_progress'] })
    if (mode === 'completed failure') data.jobs.jobs[0].conclusion = 'failure'
    if (mode === 'open failure') Object.assign(data.jobs.jobs[0], { status: 'in_progress', conclusion: null, completed_at: null,
      steps: [{ status: 'completed', conclusion: 'failure', name: 'private test output' }] })
    if (mode === 'mixed attempt') data.jobs.jobs[0].run_attempt = 2
    const replies = await child([cli, '--config', config, '--mcp'],
      frame(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'history', version: '1' } }) +
      frame(undefined, 'notifications/initialized', {}) + frame(2, 'tools/call', { name: 'system_state', arguments: { topic: 'release' } }))
    const result = replies[1].result
    // A failed step can recover before the job completes; only terminal job failure blocks.
    const broken = mode === 'completed failure'
    assert.equal(result.structuredContent.verdict, broken ? 'blocked' : 'unknown', mode)
    assert.equal(result.structuredContent.evidence[0].status, broken ? 'fail' : 'pending', mode)
    if (broken) assert.match(result.content[0].text, /Required job failed/)
    if (mode === 'mixed attempt') {
      assert.match(result.content[0].text, /Job detail unavailable/)
      assert.ok(result.structuredContent.evidence[0].references.every(ref => !ref.url.includes('/job/')))
    }
    assert.doesNotMatch(JSON.stringify(result), /private test output|Target missed/)
  }
})
