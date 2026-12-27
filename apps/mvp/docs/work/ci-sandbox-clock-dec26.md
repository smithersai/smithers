---
title: Verify the full sandbox command deadline under load
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/flows/sandbox/test/SandboxCommand.test.ts
---

Measure the full simulated hour in the command suite and preserve the
production deadline and the existing CI time budget.

The macOS runner hit its 30-second test timeout as it replayed an hour of
durable observations. The test clock also reported that a woken fiber
had failed to suspend before the clock advanced. The timeout did not
reproduce on an isolated Mac.

The durable job now crosses the former 30-minute deadline and wakes again
nine seconds before the hour. It must still start once, allow the runner
five seconds to report its timeout, and collect the result on the next
probe. A second case runs the full hour on the inline path and checks the
times of all 185 observations. Both cases use the production defaults for
probe intervals and job deadline. The durable case now exercises two late
responses in place of the repeated middle intervals.

With V8 coverage on the same Mac, the original case took 4.40 seconds.
Three runs of both cases together took 208–226 milliseconds of test time.
The same 166 distinct covered sandbox source locations and kinds were
present before and after. Run the full sandbox test target to check package
coverage. The focused timings exclude startup and do not predict runner
queue time or total CI duration.
