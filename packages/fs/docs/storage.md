# Storage and sharing

Grove uses the CitC (Client in the Cloud) design. A workspace can share a snapshot with other workspaces while each person or agent edits a private view. Sharing file content gives nobody permission to read another project.

## What a fork does

1. **Pin a tree.** A manifest names a specific version of each file. The source must keep those versions available. A new commit elsewhere cannot silently move this baseline.
2. **Read on demand.** The filesystem can list paths before downloading their contents. It fetches and caches bytes when a reader asks for them.
3. **Edit privately.** Writes replace content in the workspace’s own layer. A deletion hides a path in that view. Neither operation changes the shared tree.
4. **Fork and export.** A child starts with the parent’s current view, including existing edits. Later changes stay separate. An SFS copy exports the net changes since its own creation. Forking and exporting a copy create no Git branches or commits.

This describes the [SFS core](https://github.com/smithersai/sfs). The [macOS quickstart](quickstart.md) uses a pinned branch-folder release. [Native worktrees](worktrees.md) instead use Git and the host filesystem. Their physical sharing depends on disk support.

## Read the browser meter

Open a folder or public repository in the browser workspace. Expand **Tab files** in the header to inspect all branches of that one project. The meter uses logical file bytes. It cannot measure allocated disk blocks, memory, metadata, caches or compression.

| Number | What counts |
| --- | --- |
| Independent full copies | Every file at every path in every branch, as if copied separately |
| Used | Each known file version once across that same set of branches |
| Shared | The part of used content referenced by at least two branches |
| Private | The rest of used content, including unchanged files on just one branch |
| Saved | Full copies minus used. A version referenced three times saves two copies |

For example, fork a 10 MB project twice. Three identical branches represent 30 MB in full copies, 10 MB used and 20 MB saved. Replace a 2 MB file on just one branch with 3 MB of new content. Now full copies total 31 MB, used is 13 MB and saved is 18 MB. The other two branches still need the old version.

A local folder selection supplies file sizes and references, excluding Git metadata under `.git`. Forks reuse those references. Grove matches equal bytes as you open or edit files. Unmatched sources count separately, so savings can increase when you open another file. No background scan reads the remaining contents. A public GitHub import uses the selected tree’s blob IDs and sizes. Grove requests file bodies from GitHub for preview. Edits count their UTF-8 bytes.

**0 B** means a known zero. A closed project has no totals. Missing sizes make totals unavailable. The summary rounds in decimal units. Expand it for exact bytes. These numbers describe the current tab’s file versions, including referenced files that have never been downloaded.

## What stays private and what syncs

- **Browser.** Fork branch creates an in-memory snapshot. Edits, file identities and totals stay in the tab, including while an agent is connected. Download an edited file before closing or reloading. There is no automatic sync, commit, upload or SFS change export here.
- **Mac.** The [desktop app](https://github.com/smithersai/hub) keeps private edits locally. Optional branch sync exchanges committed Git history with a configured remote. It can fast-forward a clean branch. Divergent changes need a decision. Sync does not publish uncommitted edits or another tab’s contents.
- **Teams.** Teams can collaborate through repositories and branches they have access to. Share a reviewed change through the authorized project workflow. A shared base, an agent invite or a storage total grants no team access. The browser shows no organization-wide usage and does not mirror other people’s workspaces.

## Compare the right numbers

The homepage **disk benchmark** measured distinct physical extents on a Mac for three Hono branches after installs, builds and tests. One [published run](https://github.com/smithersai/sfs/blob/main/bench/results.md) measured 3,413 MB for Git worktrees and 1,013 MB for SFS. The 2,400 MB difference belongs to that run.

The optional [agent comparison](mcp.md) estimates sharing from committed Git blobs. With permission, it compares up to three branch tips, modeling three copies when there is only one tip. It excludes uncommitted edits, dependency installs, generated files outside Git and physical allocation. Its result appears in the walkthrough and never replaces the live browser meter.
