---
title: Trace pending main runs and repair Windows and Linux checks
status: in-progress
owner: codex-agentic-dx
area: build
updated: 2027-01-02
links:
  - https://github.com/smithersai/smithers/actions/runs/53208770936
  - https://github.com/smithersai/smithers/actions/runs/53203930111
  - https://github.com/smithersai/smithers/actions/runs/53227021958
  - packages/repo-targets/README.md
---

## Why most runs say cancelled

At 02:10 UTC on January 2, the latest 100 pushes to main spanned 5 hours
and 21 minutes. The median gap was two minutes. CI had 97 cancellations
and Platform CI had 98. All 195 had zero jobs and their last update was
within two seconds of the next push. Drift had no cancellations, 84 failures
and 16 open runs in the same window.

Each matrix keeps its active run and the newest pending revision. Older
pending revisions lose their place before GitHub creates jobs for them.
Drift groups by commit. The [diagnostic commands](../../../../packages/repo-targets/README.md#find-the-revision-that-actually-ran)
show how to identify the tested revision and compare job times.

On the [Linux run](https://github.com/smithersai/smithers/actions/runs/53208770936)
jobs started 85 to 138 minutes after the push. The median wait was 119 minutes
and the median execution took 33 minutes. Giving every push a separate matrix
would add work faster than those runners completed it. Keep both matrices
intact, group related verified fixes in one push, and measure queue time and
the age of the latest completed verdict separately.

One [macOS job](https://github.com/smithersai/smithers/actions/runs/53203930111/job/164757470995)
did start. Its annotation reports the one-hour execution limit. Investigate the
slow package targets independently of queue replacement.

## Repairs and verification

- Retention reparents the live round when it deletes completed predecessors.
  Check the original handoff in the creation decision and require that the
  predecessor is gone. Reject a foreign parent, a changed input, a missing
  decision and the rewritten root posing as the predecessor. Health discovery
  checks every suspended round before advancing the clock, including restart.
- Synchronize approval assertions with the host's actual SQL read. Create a
  new migration lock directory with private permissions before SQLite opens
  the guard. Check writer exclusion and file identity across checkpointing.
- Run the staging, process, shell and recovery cases on Windows with native
  paths and actual child processes. Exercise pagination at 256 and 257 pages,
  relaunch identity, replay summaries and the ordering of obligations on
  three runner labels.
- The [Windows storage job](https://github.com/smithersai/smithers/actions/runs/53203930111/job/164757471364)
  took 77.7 seconds on the quickstart typecheck. Run the same TypeScript
  compiler in a Node child. The 60-second deadline and original diagnostics
  remain in force. An invalid consumer must produce TS2339 at the exact
  method name. The check took 11.49 seconds before and 2.22 seconds after
  the change on macOS.
- The [Linux script gate](https://github.com/smithersai/smithers/actions/runs/53227021958/job/164836427798)
  reported a declaration change in ControlAffinity. The import now uses a
  runtime binding. The call signature is unchanged. Review also covered
  the harness fence documentation, two new predictive typecheck helpers
  and the internal replay options and worker helpers. After a concurrent
  change to native Bun jobs, check the optional inventory and target map
  fields against consumers of the previous declarations too. All 54
  packages passed the rebuilt baseline and all 48 release checks passed.
- The P40 explorer used 338 and 424 seconds locally against its 300-second
  limit. A proof refused for one line state remains disabled for every
  schedule at that state. Reuse only those refusals within one implementation
  and compare with independent attempts for all six mutants and the real
  implementation. The first revised run took 160 seconds for all 27,287
  states and 41,145 transitions. One million seeded steps took 88 seconds.
  The timings include varying load on a shared host.

Focused runs on macOS passed the affected assertions. Partial runs still
fail package coverage gates. The hosted Windows and Linux jobs must verify
the changes. In particular, recheck native directory permissions, process
cleanup, the Harbor adapter's POSIX dependencies and the full replay suite
on a volume meeting its free space requirement.
