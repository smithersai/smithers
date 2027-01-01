---
title: Format the observability and model-host tests flagged by Drift
status: done
owner: codex-chat-review
area: sdk
updated: 2027-01-01
links:
  - packages/smithers/flows/observability/test/OtlpJson.test.ts
  - packages/smithers/agent/model-host/test/BoundedJson.test.ts
  - packages/smithers/agent/model-host/test/HostDiagnosticsModel.test.ts
---

Drift job 164749431401 flagged four test files. The app-core receipt test
already passed after a8fa41ef. The pinned dprint 0.67.1 adjusted line breaks
and string quotes in the other three files.

All three packages passed dprint check. The emitted JavaScript syntax trees
matched before and after formatting, including the decoded string values.
