---
title: Format SDK tests and synchronize the database reference for Drift
status: done
owner: codex-chat-review
area: sdk
updated: 2027-01-01
links:
  - apps/site/public/llms-full.txt
  - https://github.com/smithersai/smithers/actions/runs/53212003081/job/164782788953
  - packages/smithers/flows/observability/test/OtlpJson.test.ts
  - packages/smithers/agent/model-host/test/BoundedJson.test.ts
  - packages/smithers/agent/model-host/test/HostDiagnosticsModel.test.ts
---

Drift job 164749431401 flagged four test files. The app-core receipt test
already passed after a8fa41ef. The pinned dprint 0.67.1 adjusted line breaks
and string quotes in the other three files.

All three packages passed dprint check. The emitted JavaScript syntax trees
matched before and after formatting, including the decoded string values.

Drift job 164782788953 passed the declaration baseline for all 54 packages. Its only remaining mismatch
was the generated full documentation. Regeneration updated one paragraph describing lost database connections.
The paragraph matches both the package reference and its rendered documentation source byte for byte.
All seven site generators passed in check mode. All 38 documentation tests passed.
