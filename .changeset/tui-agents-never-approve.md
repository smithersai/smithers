---
"@smthrs/cli": patch
---

Fix approvals, undo and saved conversations in the terminal agent.

- The agent can no longer continue a paused flow run or rerun a flow only a person may start.
- Under `--approve ask`, Git runs unasked only in the workspace's own repository, and asks for the rest of the session once **a** allows anything.
- A conversation opens in one terminal at a time, so a second `-c` no longer runs its workers again.
- A restored monitor's command shows its approval while nothing else runs.
- Undo refuses a block that changed since the run instead of undoing one that looks like it.
- Writes that land before their call fails, and shell calls that also change something no diff can show, keep their diffs and undo.
- Cancelling a command settles even when a process it left behind holds its output open.
- A Codex worker that reconnects and finishes is done, not failed.
