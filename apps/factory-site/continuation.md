# Continue a committed branch

Run `continuation.mjs` with Node 24 and Git 2.50 or newer on macOS or Linux. It uses the configured Git `origin` and the same named branch on each machine. Use a trusted repository and a separate, trusted Git remote. The tool never pushes, transfers working files, or deletes a checkout.

## First Mac

Use the project’s normal publication process to publish the branch you want to continue. Pause edits, then run these commands from the directory containing this tool. Keep the receipt outside the project.

```sh
node continuation.mjs status "$HOME/work/project"
node continuation.mjs handoff "$HOME/work/project" "$HOME/from-mac.json"
node continuation.mjs check-eviction "$HOME/work/project"
```

`backedUp` means the live remote branch has exactly the current commit. The report counts tracked changes, untracked files and ignored entries separately. `ready` allows handoff of the committed branch. Ignored files stay on the source machine. The handoff command refuses pending edits, hidden assume-unchanged entries, operations in progress and remote mismatches. It exclusively creates a private file with a version, branch, commit and origin fingerprint. Anyone who can read the file can see the branch name and commit. Share it only through a trusted private channel.

## Cloud sandbox

Use a scratch directory in a sandbox with Node, Git and authorized access to the same remote. Supply the script and receipt through an approved channel. Never copy host credentials. Replace the example origin with the exact origin used on the first Mac.

```sh
node continuation.mjs resume from-mac.json https://github.com/owner/project.git ./project src
node continuation.mjs hydrate ./project docs tests
```

Use a new destination. Resume validates the receipt, checks the remote before cloning, verifies the selected branch and commit and checks the remote again. A stale receipt requires a new handoff. Failed operations preserve the new directory for inspection. The sparse clone starts with root files and the requested directories. Blob downloads are deferred where the Git server supports filtering. Hydration expands the selection in a clean sparse tree. It refuses local changes and ignored entries.

Work in this Git checkout, then commit and publish using the repository’s approved process. Create the next receipt after the remote confirms the commit.

```sh
node continuation.mjs handoff ./project ./from-sandbox.json
```

[Smithers Cloud mounts](../sh/README.md#commit-a-file-from-the-terminal) use a separate CitC publication path. `sfs commit` publishes to CitC. This companion verifies Git branches only. Keep the new clone outside any mounted project. A Git remote must be reachable for the round trip.

## Second Mac

```sh
node continuation.mjs resume from-sandbox.json https://github.com/owner/project.git "$HOME/reopened" src
node continuation.mjs status "$HOME/reopened"
```

Compare `head` with the second receipt. Keep the source checkout if any state remains local.

## Eviction policy

`check-eviction` is a read-only check. Exit 2 identifies blockers including unsynced edits, missing or changed remote tips, ignored entries, stashes, local tags or notes, other branches, worktrees, sparse index entries, submodules and Jujutsu state. It also checks the object database against the verified branch history. Additional refs and objects outside that history block eviction, including recoverable commits held only by reflogs after a reset. This conservative check may flag objects from other remote branches. Exit 1 means verification failed. Exit 0 means no listed blocker was found at that instant. This check covers the branch and working files. It cannot establish remote retention, detect unrelated private files inside Git metadata, or certify a whole machine backup. There is no automatic eviction command.

Run `node --test continuation.test.mjs` for a local round trip through three temporary worktrees with a temporary bare remote. It checks remote drift, incremental hydration, blocked handoffs, private file preservation and divergent branches.
