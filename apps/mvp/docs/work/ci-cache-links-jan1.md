---
title: Check recorded symlinks against native link text
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53137378332/job/164583748552
  - packages/smithers/build/build-cli/test/ObservedReads.test.ts
---

Check that the trace keeps POSIX names while recording the exact native link
target. Retargeting the command must invalidate the record.

The hosted Windows failure recorded backslashes in the target. The
fixture now checks the real link text against the host path spelling
and compares the full record, including the literal POSIX trace name.
It then points the link to a second file and requires a cache miss
before removing the link and checking reuse.

On macOS the suite passed 215 cases with nine existing skips. The
filtered suite did not meet the package-wide coverage gates. Native
Windows confirmation remains outstanding.
