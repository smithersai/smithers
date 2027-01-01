---
title: Preserve migration gate failures on hosts without a sandbox
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53137378332/job/164583748477
---

Reproduce the Windows refusal order on a simulated host. Preserve the
run-state check, confinement requirement, sealed recheck and apply lock.

The new Windows host simulation reproduced an early `no-sandbox`
refusal. Apply now validates the root and surveys through the read-only
plan layer before acquiring the sandbox. An unacknowledged project
refuses with `run-state-blocked`. After acknowledgement, the same host
refuses with `no-sandbox`. Each refusal preserves the entire tree.

On macOS the command, gate, dry run, host seat, missing credential,
seal and lock tests passed across two runs. One of 71 cases, crashed
checkpoint recovery, timed out on the first run and passed alone with
the original deadlines. The fixture used the packaged Darwin arm64
helper from `@smthrs/platform-node` 1.0.0-rc.28. The filtered runs did
not meet package-wide coverage. Native Windows CI remains outstanding.
