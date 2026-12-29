---
title: Exercise coding and replay with the same inputs as the installed host
status: done
area: factory
owner: codex-dx
updated: 2026-12-28
links:
  - .smithers/coding-project.json
  - .smithers/flows/test/coding-landing.test.ts
  - .smithers/flows/test/wrapped.test.ts
  - .smithers/flows/test/todo-pause.test.ts
---

Source children launched from a temporary repository need the checkout's
VibeLang loader. Packaged children still run the shipped entry. The Bun
landing fixture uses its native SQLite layer. Tests for human decisions
now restore operator authority on restart and exercise denial before the
operator acts. The stable plan uses a valid workspace ref.

Keep the clock for HTTP requests live. Advance only the two-second wait
between pull observations and assert all 150 waits on exhaustion. Replay
two evaluations of the same memory candidates and check both recorded
decisions and the exact prompt bytes on resume.

The project configuration narrows the excerpts sent to the planner to fit
the existing budget. The full files still contribute to source identity.

The codingRuntime, memory, codingConfigBun, codingBundle and codingBundleBun
targets passed on Linux. All 56 landing cases passed on Node and on three
consecutive Bun runs. The wrapped suite passed 43 cases with one skip.
