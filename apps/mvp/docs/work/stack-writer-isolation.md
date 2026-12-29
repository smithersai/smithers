---
title: Model another writer without moving the publisher’s tracking ref
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .smithers/flows/test/coding-publish-stack.test.ts
---

A push from the publishing checkout can move its own tracking ref.
When jj imports that move, the original stack tip can disappear before
the test exercises the lease.

Make the other writer update the bare remote directly, conditional on
the previously published tip. Require the remote and local views to
diverge before testing eviction or a journaled receipt. The publisher
still pushes through its real lease and must preserve the other head.
