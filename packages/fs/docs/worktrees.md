# Worktrees CLI

`smthrs worktrees` gives each branch or agent its own Git linked worktree without running a background daemon. Where the filesystem allows it, a worktree takes almost no disk until files change.

```sh
smthrs worktrees create fix-login
cd ../app.worktrees/fix-login
```

## Commands

| Command | Effect |
| --- | --- |
| `create NAME` | Make a folder on a new branch, or open an existing branch |
| `list` | Show every worktree with its branch, storage strategy and folder |
| `status [NAME]` | Show unsaved work and whether a process is running inside |
| `diff NAME` | Show commits, edits and new files since creation |
| `clean NAME`, `clean --all` | Remove worktrees that hold nothing unsaved; branches with commits stay |
| `gc` | Clean up leftovers from interrupted commands or deleted folders |

Every command supports `--json`.

## Storage strategies

`create` probes the volume and chooses the first strategy that works:

| Strategy | Where it works | Disk for one more worktree |
| --- | --- | --- |
| `clone` | macOS on APFS | Only files that change |
| `reflink` | Linux on Btrfs, XFS or bcachefs | Only files that change |
| `overlay` | Linux as root (when not using pnpm or Bun lockfiles) | Only files that change |
| `copy` | Everywhere else | One checkout, like `git worktree` |

On Linux XFS, three extra worktrees of the Smithers repository added 55 MB instead of 2 GB. On macOS, creation took under 6 seconds instead of 19 seconds after an initial 10-second base setup.

## Safety guarantees

`clean` refuses when a worktree has uncommitted edits, non-rebuildable ignored files such as `.env`, detached commits, an in-progress rebase or merge, a Git worktree lock, or a live process working inside the folder.

Each `smthrs worktrees` folder runs its own package install at normal disk speed. When you want shared `node_modules` and build outputs across branches on macOS, use [`sfs`](quickstart.md).
