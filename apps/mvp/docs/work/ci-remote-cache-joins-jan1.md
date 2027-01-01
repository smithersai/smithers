---
title: Verify cache transfer sharing with the real requests
status: done
owner: codex-bun-process
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724738122
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724737899
  - packages/smithers/build/build-cli/test/RemoteCacheFastPath.test.ts
---

The previous transfer test replaced the shared operation group. Both ImportRules and NoModuleMocks caught it.
The real cache counts completed joins after a response, so the loopback server needs an earlier signal to release
each request. The second restore asks for another file after joining the missing download. The second publication
records its probe time and joins the upload in the same turn. Both waits are bounded and release their gates on failure.

ImportRules passed both rules over 647 files. The five focused suites passed all 129 cases on macOS, including
NoModuleMocks. In 30 more successful runs the second probe added 1.94 to 8.93 ms, above the 0.01 ms reporting
precision. Vitest warned about worker shutdown on the loaded host. The filtered runs fell short of package-wide
coverage. No deadlines or thresholds changed.
