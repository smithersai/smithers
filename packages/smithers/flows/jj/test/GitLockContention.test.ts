import { expect, it } from "vitest"
import { isGitLockContention } from "../src/index.ts"

it("recognizes Git's index creation failure only when the index lock already exists", () => {
  for (
    const message of [
      "fatal: Unable to create '/repo/.git/index.lock': File exists.\n\nAnother git process seems to be running.",
      "Error: Unable to create '.git/index.lock': File exists.\n",
      "Unable to create 'C:\\work tree\\.git\\index.lock': File exists",
      "fatal: Unable to create '/team's repo/.git/index.lock': File exists."
    ]
  ) expect(isGitLockContention({ message }), message).toBe(true)
  for (
    const message of [
      "fatal: Unable to create '/repo/.git/private.index.lock': File exists.",
      "fatal: Unable to create '/repo/.git/config.lock': File exists.",
      "fatal: Unable to create '/repo/.git/index.lock': Permission denied.\nFile exists.",
      "fatal: Unable to create '/tmp/file': File exists.\nSee '/repo/.git/index.lock': File exists.",
      "fatal: Unable to create '/repo/.git/index.lock': File exists elsewhere"
    ]
  ) expect(isGitLockContention({ message }), message).toBe(false)
})

it("classifies only confirmed shared index and ref contention without executing work", () => {
  for (
    const message of [
      "Could not acquire lock for index file: could not be obtained immediately after 1 attempt(s). '/git/index.lock'",
      ...["File exists", "another Git process", "reference already locked"].map((detail) =>
        `cannot lock ref 'refs/heads/main': ${detail}`
      )
    ]
  ) expect(isGitLockContention({ message })).toBe(true)
  for (
    const message of [
      "source conflict in index.lock",
      "Could not acquire lock for index file: could not be obtained immediately after 1 attempt(s). '/git/private.index.lock'",
      "Could not acquire lock for index file: '/git/index.lock': permission denied",
      "cannot lock ref 'refs/heads/main': permission denied",
      "cannot lock ref 'refs/heads/main': is at abc but expected def",
      "invalid revision"
    ]
  ) expect(isGitLockContention({ message })).toBe(false)
})
