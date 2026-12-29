# Grove

Grove gives every branch or agent its own low-disk folder without copying the whole repository. It combines two modes under one product: **`sfs`** (`~/s/<project>/<branch>`, which shares `node_modules` and build output across branches on macOS) and **`smthrs worktrees`** (daemonless copy-on-write Git worktrees for macOS and Linux). The local tools need no account. Grove is [open source](https://github.com/smithersai/sfs).

## Pages

- [Quickstart](quickstart.md): Install `sfs`, add a repository, make a branch, remove it.
- [Connect an agent](mcp.md) with the Grove MCP server.
- [How it works](how-it-works.md): Branches, disk sharing, removal and generated files.
- [Worktrees CLI](worktrees.md): Daemonless copy-on-write worktrees on macOS and Linux with `smthrs worktrees`.
- [Commands](commands.md): `sfs` commands, `--json`, exit codes and variables.
- [Limits](limits.md): What is slower, what is not supported, and what stays private.
- [Troubleshooting](troubleshooting.md): Messages and what to do.
