---
title: Keep virtual clocks monotonic and stored failures replayable
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/fuzz/docs/README.md]
---

Negative sleeps wake at the current virtual time, in timer order. The driver
rejects invalid limits before evaluating the property. A non-string encoder
result now yields a replayable tape. Readers accept both LF and CRLF files.

The statistics reference retains the tested hit-bucket semantics. A label
observed once in one execution and twice in another contributes two pairs.

Verified with in-memory replay, deterministic virtual timers and scoped
single-worker tests, including the previous regression and Wave 10 suites.
