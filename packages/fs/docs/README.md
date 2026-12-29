# Grove

Grove gives people and agents separate workspaces on shared file content. Open a folder in the browser, use SFS on macOS or work in native Git worktrees. The browser preview and local tools need no account.

Open [the workspace](/app/) and select **Choose a folder** to work locally. For a public GitHub repository, open **Advanced**. Importing it requests the tree and file previews from GitHub over the network.

Try [the four-byte example on GitHub](https://github.com/smithersai/grove) to see what happens when two branches share a file and one changes.

## Storage at a glance

Fork a branch in the browser workspace. **Tab files** shows the content used and saved across this project. Expand it for exact bytes and the full-copy baseline. The [storage guide](storage.md) explains CitC, private edits, branch sync and team boundaries.

## Pages

- [Quickstart](quickstart.md): Install `sfs`, add a repository, make a branch, remove it.
- [Connect an agent](mcp.md) on this computer or through Grove Cloud.
- [How it works](how-it-works.md): Branches, disk sharing, removal and generated files.
- [Worktrees CLI](worktrees.md): Daemonless copy-on-write worktrees on macOS and Linux with `smthrs worktrees`.
- [Commands](commands.md): `sfs` commands, `--json`, exit codes and variables.
- [Limits](limits.md): What is slower, what is not supported, and what stays private.
- [Troubleshooting](troubleshooting.md): Messages and what to do.
