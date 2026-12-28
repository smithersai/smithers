# Limits

## What is slower

Every file goes through a local file server, so work that touches many files takes longer than on a plain disk. In [our benchmark](https://github.com/smithersai/sfs/blob/main/bench/results.md), three `npm ci` runs at once took about twice as long as in three git worktrees. Searching took 1.4 to 1.6 times as long, building 1.2 to 1.5 times, and type checks with tests 1.0 to 1.3 times. The first `git status` in a folder after a restart reads every file.

## Not supported in `sfs` (`~/s`)

- Linux and Windows (use [`smthrs worktrees`](worktrees.md) on Linux).
- `jj` inside a branch folder. Use Git there.
- Git LFS contents, submodules, and file names that are not UTF-8.
- `git worktree add` into `~/s`. Use `mkdir`.
- Finder does not open an unchanged file whose name has an accent. The terminal and editors that use plain paths do.

Hooks in the `.git/hooks` folder of your checkout are not copied. A relative `core.hooksPath` works.

## What leaves your machine

Nothing, until you run `sfs login` with the address of a Hub. `sfs` talks only to your repository's own `origin`, with your Git credentials.

## Security

Mounting needs no admin rights and no system extension. Other users of the Mac cannot read `~/s`. `sfs` keeps credentials out of command lines, logs and messages.

## Price

Smithers Trees is free under the MIT license. Nothing is for sale.
