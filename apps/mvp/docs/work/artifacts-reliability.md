---
title: Preserve durability when reusing a read-only artifact
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/artifacts/docs/README.md]
---

The published blob can be opened read-only for a repeated sync. Required
durability still propagates a failed payload sync. Verified in a temporary
Node.js store and with injected sync outcomes.

The Node.js install examples include the host package. The documented
`ImmutableCache` import remains available through the package root.
