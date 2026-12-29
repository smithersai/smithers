---
title: Recheck agent journal events and terminal replay
status: done
area: agent
owner: Codex b855
updated: 2026-12-29
links:
  - https://github.com/smithersai/smithers/actions/runs/52492992374/job/162401238529
  - https://github.com/smithersai/smithers/actions/runs/52492992374/job/162401238013
---

Reproduce the missing budget warning, the write refusal and the character
baseline failures. Check terminal replay after a file changes between turns.
Keep capability checks, observed reads and persisted evidence intact.

Supervised local reads now observe files again after the next model
response, even under a directory the workspace summary skips. A rejected
answer cannot reappear when its correction runs out of frames. A previous
answer stays inside the untrusted data boundary.

The regression suite checks the budget warning and the write refusal in
the recorded journal. Character evaluations use the profile for the
behavior each scenario exercises. No acceptance threshold changed.

The terminal replay exercises undo during a running turn. It waits for
the composer after a bare Escape and also sends an encoded Escape and
text in one write to verify that the first character reaches the draft.
