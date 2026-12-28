import assert from "node:assert/strict"
import { once } from "node:events"
import * as http from "node:http"
import { test } from "node:test"
import * as H from "../../src/internal/HttpProxyPolicy.ts"
import { observeUpstream } from "../../src/internal/SecretProxyResponse.ts"

async function withServer(body) {
  const server = http.createServer((req, res) => {
    if (req.url === "/partial") {
      res.writeHead(206, { "content-range": "bytes 0-2/12" })
      res.end("abc")
    } else if (req.url === "/encoded") {
      res.writeHead(200, { "content-encoding": "gzip" })
      res.end("bytes")
    } else if (req.url === "/overflow") res.end("123456789")
    else if (req.url === "/head") {
      res.writeHead(200, { "content-length": "53" })
      res.end()
    } else if (req.url === "/unchanged") {
      res.writeHead(304, { "content-length": "53" })
      res.end()
    } else if (req.url === "/abort") {
      res.writeHead(200, { "content-length": "100" })
      res.flushHeaders()
      res.write("x")
      setImmediate(() => res.destroy())
    } else {
      res.writeHead(201, { "connection": "x-private", "x-private": "remove", "x-public": "preserve" })
      res.end("hello")
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const origin = `http://127.0.0.1:${server.address().port}`
  const request = (path, method = "GET", limit = 32) =>
    new Promise((resolve, reject) => {
      const req = http.request(origin + path, { method }, (res) => {
        let settled = false
        const finish = (value) => {
          if (settled) return
          settled = true
          resolve(value)
          res.destroy()
        }
        observeUpstream(res, {
          isSettled: () => settled,
          failError: (e) => finish({ error: e.code ?? e.message }),
          fail: (error) => finish({ error }),
          chunks: [],
          concat: Buffer.concat,
          boundary: { redact: (x) => x, redactBytes: (x) => x },
          hopByHop: new Set(["connection", "transfer-encoding"]),
          method,
          complete: (status, headers, body) => finish({ status, headers, body: body.toString() })
        }, limit)
      })
      req.on("error", reject)
      req.setTimeout(3000, () => req.destroy(new Error("bounded request timed out")))
      req.end()
    })
  try {
    await body(request)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}
// 7854837cacc2eeeb7c725ee77eb504069dec4903: reject partial-body
// response oracle before returning attacker-selected fragments.
test("real HTTP partial and encoded responses fail closed; whole identity response remains usable", async () =>
  withServer(async (request) => {
    assert.deepEqual(await request("/partial"), { error: "upstream returned a partial response" })
    assert.deepEqual(await request("/encoded"), { error: "upstream returned an encoded response" })
    const whole = await request("/whole")
    assert.equal(whole.status, 201)
    assert.equal(whole.body, "hello")
    assert.equal(whole.headers["content-length"], "5")
    assert.equal(whole.headers["x-private"], undefined)
    assert.equal(whole.headers.connection, undefined)
    assert.equal(whole.headers["x-public"], "preserve")
  }))
test("real HTTP response limits and early-close failures settle without exposing a truncated body", async () =>
  withServer(async (request) => {
    assert.deepEqual(await request("/overflow", "GET", 8), { error: "upstream response is too large" })
    assert.equal((await request("/overflow", "GET", 9)).body, "123456789")
    assert.match((await request("/abort")).error, /ended early|ECONNRESET/)
  }))
test("HEAD and 304 preserve representation length while returning no body", async () =>
  withServer(async (request) => {
    for (const [path, method] of [["/head", "HEAD"], ["/unchanged", "GET"]]) {
      const result = await request(path, method)
      assert.equal(result.headers["content-length"], "53")
      assert.equal(result.body, "")
    }
  }))
test("upload bound first-overflow state machine differential, including exact boundary and later chunks", () => {
  let seed = 713
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  for (let trial = 0; trial < 600; trial++) {
    const max = random(80), state = { bytes: 0, rejected: false }, chunks = []
    let sum = 0, over = false
    for (let i = 0; i < 20; i++) {
      const chunk = Buffer.alloc(random(14), i), previous = over
      if (!over) {
        sum += chunk.length
        over = sum > max
      }
      const first = H.appendUploadChunk(state, chunks, chunk, max)
      assert.equal(first, !previous && over)
      assert.equal(state.rejected, over)
      assert.equal(chunks.reduce((n, c) => n + c.length, 0), over ? 0 : sum)
    }
  }
})
