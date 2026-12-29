import assert from "node:assert/strict"
import test from "node:test"
import { failure, retryTime } from "./github.mjs"

test("GitHub throttling uses supplied times and keeps service details private", () => {
  const now = Date.UTC(2026, 5, 1, 12)
  const headers = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 180) })
  const reset = retryTime(headers, now)
  assert.ok(reset)
  headers.set("retry-after", "10")
  assert.equal(retryTime(headers, now), reset)
  headers.set("retry-after", "300")
  assert.notEqual(retryTime(headers, now), reset)
  headers.set("retry-after", new Date(now + 180000).toUTCString())
  assert.equal(retryTime(headers, now), reset)
  assert.equal(retryTime(headers, now + 300000), "")
  assert.equal(retryTime(new Headers({ "x-ratelimit-reset": String(now + 50000) }), now), "")
  for (const [status, message, expected] of [
    [403, "secondary rate limit", /request limit/], [403, "forbidden", /denied/],
    [404, "missing", /public/], [429, "slow down", /request limit/],
    [503, "service", /later/], [409, "repository is empty", /empty/], [422, "data", /try again/]
  ]) {
    const text = failure({ headers: new Headers(), status }, { message: message + " private detail" }, false)
    assert.match(text, expected)
    assert.doesNotMatch(text, /private detail/)
  }
})
