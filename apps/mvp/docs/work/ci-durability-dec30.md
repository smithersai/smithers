---
title: Exercise required payload sync through the Bun host
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/platform-bun/test/BunArtifact.test.ts
  - packages/smithers/flows/artifacts/src/FileSystemArtifactStore.ts
---

A refusal to sync a directory and a refusal to sync artifact bytes
have different consequences. Publish and deduplicate on the real
host. On a fresh store, refuse only the new payload sync. Require
the exact error and prove no blob was published. The artifact cases
passed locally under both Node and Bun. Windows needs CI.
