---
title: Check package refresh over a prompt larger than a pipe buffer
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/smithers/build/targets/test/PackageJson.test.ts
  - https://github.com/smithersai/flows-proto/actions/runs/53069365079/job/164333020038
---

Make the offline fixture consume the complete prompt before it answers.
Keep the real child process, stdin error handling and offline cache checks.

The old fixture could respond while the parent was still writing.
The updated fixture records the complete UTF-8 input before writing the
model response. The test checks both a large README and the trailing
source listing before checking the manifest and the offline cache.

The same prompt exposed the reported broken pipe in the standalone
flows-proto fixture. Smithers preserves a child exit diagnostic on a
broken pipe, so the received prompt is verified directly. All 93
package manifest tests passed on the Pro. The focused run did not meet
the package-wide coverage thresholds.
