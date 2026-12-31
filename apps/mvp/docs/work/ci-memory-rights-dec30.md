---
title: Prove denied memory reads and keep wiki identifiers portable
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/agent/src/internal/memory/wiki.ts
  - packages/smithers/agent/test/Memory.test.ts
  - packages/repo-targets/test-utils/windows-access.mjs
---

The Windows runner returned locked contents and duplicated a decision
already in the catalog. Exercise real file read and directory enumeration
denials, prove restoration, and use repository identifiers in the catalog.

Assert read refusal before selection and verify the original data after
restoring each entry. On Windows, deny reading a known child separately
from enumerating its parent. Assert native jj output paths as whole lines.
Use slash-separated identifiers to deduplicate catalog pages.

The 83 memory cases, 115 shared fixture cases and 49 graph contracts
passed on macOS. The focused runs do not satisfy package coverage.
Windows ACL execution remains for the hosted suite.
