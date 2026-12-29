# Give each agent its own worktree

`smthrs worktrees` gives each branch or agent its own folder. Where the
filesystem allows it, a folder takes almost no disk until something in it
changes.

```sh
smthrs worktrees create fix-login     # new branch fix-login, from HEAD
cd ../app.worktrees/fix-login         # printed by the command
```

Each folder is an ordinary Git linked worktree. Git, editors, test runners and
agents need no setup, and commits land in your repository as usual.

## Commands

| Command | Effect |
| --- | --- |
| `create NAME` | Make a folder on a new branch, or open the branch if it exists here or on `origin` |
| `list` | Show every worktree with its branch and folder |
| `status [NAME]` | Show what each one holds that exists nowhere else, and whether a process works in it |
| `diff NAME` | Show every change since it was created: commits, edits and new files |
| `clean NAME`, `clean --all` | Remove worktrees that hold nothing unsaved. Branches with commits stay |
| `gc` | Delete what interrupted commands and deleted folders left behind |

Every command prints JSON with `--json`. `create` takes these options:

| Option | Meaning | Default |
| --- | --- | --- |
| `--from REF` | Commit, tag or branch to start from | `HEAD` |
| `--detach` | Check out a commit without a branch | off |
| `--dir FOLDER` | Folder that holds the worktrees | `REPOSITORY.worktrees`, beside the repository |
| `--strategy NAME` | How files are stored | chosen for the filesystem |

If nothing beside the repository is writable, worktrees go to
`~/.smithers/worktrees`.

## How files are stored

`create` tries the filesystem and takes the first strategy that works:

| Strategy | Where it works | Disk for one more worktree |
| --- | --- | --- |
| `clone` | macOS on APFS | Files that change |
| `reflink` | Linux on Btrfs or XFS | Files that change |
| `overlay` | Linux as root, such as a Cloudflare sandbox, unless pnpm or Bun is used | Files that change |
| `copy` | Everywhere else | One checkout, as with `git worktree` |

`status` prints the strategy for this repository and the reason for it.

`clone`, `reflink` and `overlay` keep one read-only checkout for each commit in
the repository's `.git` folder. A second commit adds only the files that differ.

Shared files still need file records. For the 24,000 files of the Smithers
repository, one more `reflink` worktree took 18 MB on XFS and 48 MB on Btrfs,
against 650 MB for `git worktree`.

An `overlay` is a mount, and a restart removes mounts. The edits stay on disk.
The folder then holds only `NOT-MOUNTED.txt`, and `smthrs worktrees status`
mounts it again. Use `--strategy copy` on a server where that is not acceptable.

## Dependencies

A new worktree has no `node_modules`. Install as in any new checkout. The folder
is an ordinary one on your disk, so an install takes as long as in a
`git worktree`.

pnpm and Bun link packages from one store, and a link cannot leave its
filesystem. An overlay mount is a filesystem of its own, so a repository with
`pnpm-lock.yaml`, `bun.lock` or `bun.lockb` gets `copy` instead: a second copy of
the source costs less than a second copy of every dependency. npm copies
packages into each checkout with every strategy.

## What is never deleted

`clean` refuses, and says why, when a worktree has:

- uncommitted or new files
- ignored files that no tool can make again, such as `.env`
- commits on no branch, or submodule commits on no remote
- an unfinished rebase, merge, cherry-pick, revert or bisect
- a lock from `git worktree lock`, except the one Smithers puts on each `overlay`
- a process whose working directory is inside

`--force` overrides all of these except commits. Folders that a tool makes again
do not count: `node_modules`, `.next`, `.turbo`, `.parcel-cache`, `zig-out`,
`.zig-cache`, `target` and `__pycache__`, each beside its manifest.

A command that is killed leaves nothing you need to repair. The next `create`
with that name, or `gc`, undoes it, or keeps the worktree if it is complete.
Commands that change the same worktree wait for each other, so any number of
agents can run them at once.

## Limits

- Uncommitted edits of your checkout are not in a new worktree. Commit them first.
- Git hooks do not run while a worktree is created.
- In a sparse checkout, the strategy is `copy` and Git writes the chosen files.
- Installed dependencies and build output are not shared between worktrees.
- Submodule folders are empty until you run `git submodule update --init`.
- Plain Git commands also work on these folders. After `git worktree remove`,
  `gc` clears the record. Git refuses to remove an `overlay` worktree, because
  it is a mount: use `smthrs worktrees clean`.
