---
"@smthrs/effect-electric": minor
---

The shape proxy keeps what Electric, or a gateway in front of it, says about the host on the server.

- An error answer other than a 409 has no body. A 400 quoted the host's `where`; the log line's `rejected` names the
  parameters Electric refused.
- A gateway's `set-cookie`, `clear-site-data`, `strict-transport-security` and `proxy-authenticate` are dropped.
- No answer waits for an upstream body whose `cancel()` stalls.
- A failed `rowAccess.validate` keeps its `retryAfter` and `upstream`.
- `url` keeps its path, and `ShapeProxy.config` fails with a `ConfigError` for an `ELECTRIC_URL` that isn't an `http` or
  `https` URL.
- Each request has its own `x-request-id` when tracing is off.
