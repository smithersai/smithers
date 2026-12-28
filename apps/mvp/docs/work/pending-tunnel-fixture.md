---
title: Exercise the pending CONNECT deadline and shutdown deterministically
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/blob/13694e7dbc89894ea8aa4d92ff67535200e9acf0/packages/smithers/build/targets/test/Secret.test.ts
---

A reserved IP can be refused immediately or answered by an intermediary.
The old shutdown test sometimes observed a completed connection. An
early refusal could also satisfy the 502 assertion without testing the
deadline.

Start the real loopback client first, then hold the proxy's outbound
socket pending. Assert that it survives until the last millisecond,
is destroyed at expiry and returns 502. For shutdown, confirm the dial
has started and require the pending socket and client to close under
the existing deadline. The tests for established and refused tunnels
still use real connections.

Run the complete suite from `packages/smithers/build/targets` with
`pnpm exec vitest run` to include the four package coverage checks.
