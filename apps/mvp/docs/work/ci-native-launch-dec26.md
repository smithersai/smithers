---
title: Reduce repeated native replay startup time
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/ci/test/native/Parity.test.ts
  - packages/ci/test/native/Trial.test.ts
  - packages/ci/test/native/ReplayEnvironment.test.ts
---

Measure three native replay files above the five minute budget using the
same repositories, installs, assertions and coverage gate. Include CLI
build time in the comparison and keep the source launcher exercised.

Native units can run several files under the first file's label. The
Detect unit included Parity, where five tests spent over six minutes on
one Linux runner. Check individual Vitest file times before attributing
the whole unit to its label.

The three slow suites now build the release launcher once each, with no
fallback executable. Every replay still owns its installs, homes, outputs
and caches. Parity keeps both the temporary launcher and the source
checkout providing its linked modules visible to the Linux jail. The
history, command and report suites still run the source launcher. The
test-part isolation check covers the new fixture. The state reader also
passes the formatter that failed the prior drift check.

From packages/ci, compare the same three files with Node 26 and three
workers. This timing sample collects coverage but cannot meet the whole
native suite's thresholds alone.

```sh
pnpm exec vitest run --config vitest.part-native.config.ts --maxWorkers=3 \
  test/native/Parity.test.ts test/native/ReplayEnvironment.test.ts test/native/Trial.test.ts
```

Two alternating local macOS arm64 pairs took 127 and 136 seconds from
source, and 86 and 96 seconds including the bundle builds. All 24 cases
passed each time. Work on the host overlapped with a Linux VM and the
second pair included the Linux visibility correction. These timings
describe the selected files only. Run the full gate at the workspace root
with `pnpm exec smthrs ci //packages/ci:testNative --jobs 2`. The complete
Linux arm64 suite passed all 19 files with 166 tests and four conditional
skips. The five suites that use the staged launcher also passed all 33
cases on macOS. Full macOS verification remains open. Separate install
checks stalled at npm startup over SSH and in the desktop session. A
sample showed npm waiting in Launch Services while setting its process
title. Pinning npm 11.16.0 did not resolve the stall.
