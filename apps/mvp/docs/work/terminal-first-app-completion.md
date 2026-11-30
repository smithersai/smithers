---
title: Terminal-first app completion
status: in-progress
area: app
owner: Codex
updated: 2026-11-30
links: ["../../../../apps/sh/README.md", "../../../../apps/sh/worker/CitcBridge.ts"]
---

Will asked to trace the running terminal-first app and work through it to completion. Start with what a person sees when they open a repository.

## Repository open and fork

The browser and CLI use the sandbox API. The app records sandbox ownership, driver permissions, forks, quotas, and changesets in its hub. The CitC Hub separately records file contents, commits, refs, and the exact commit mounted in each sandbox. In the November 29 production build, opening a repository created or reused the app sandbox. The CitC bridge could seed a README and link the sandbox to a snapshot. The tested fork inherited its parent’s snapshot.

A signed-in end-to-end check exercised repo open, fork, container command execution, a kernel FUSE mount, and a temporary file write/read/remove through the mount. A separate API check accounted for an empty checkout: the parent sandbox was pinned to a tree with zero entries, while the current Hub ref had one seeded README. The child reproduced its parent's tree. A successful write through the mount therefore proves filesystem I/O but says nothing about whether the repository's source was imported.

## Draft recovery

On 2026-11-29 a production check wrote a unique file through the FUSE mount on a disposable fork and ran `sfs flush`. An independent signed-in HTTP client fetched the sandbox snapshot, checked the path and SHA-256 in its overlay, and read back the exact bytes from Hub. The pinned base commit was identical before and after the flush.

The check gracefully stopped that fork's daemon, waited for the old mount to disappear, and started the shipped boot helper with a fresh mount point and previously absent cache and overlay directories. The new FUSE mount returned the same file hash. The check removed the file, flushed again, verified its absence from the durable overlay, and stopped the fork. This covers process replacement with fresh local storage inside one container. Whole-container eviction and abrupt failure before a flush are separate cases.

## Changeset publication

The shipped container installs a post-commit hook. In a mounted repository the hook attempts an SFS commit, then posts metadata to the app when it has an app URL, sandbox ID and app credential. Both publication commands discard failures. The hosted Worker supplies the sandbox ID and the SFS endpoint. Its launch environment does not supply the app URL or credential expected by the hook.

In the November 29 build the REST and MCP merge handlers both called `HubCore.mergeChangeset`. That method enforced maintainer and stack ordering, updated the main sandbox’s recorded head, marked the changeset merged and updated child records. Its writes targeted the app store. That implementation had no call to land a CitC stack or publish to GitHub. Ruling GH-11 requires an explicit GitHub action. The earlier app already has a durable [Publish flow](../../worker/branch/Publish.vibe) that creates a branch, commit and pull request for the person who requested publication. The terminal merge path does not invoke it.

A disposable loopback integration on November 30 reproduced the gap using the public app and CitC HTTP endpoints. A fork contained `merge-receipt.txt` with SHA-256 `88a7e25b0404b12174b85e61c60c37b7b6b3edf0a5c96688ce8e567ec08831c5`. The test submitted its real CitC commit ID as the app commit receipt, created a changeset, and invoked the maintainer merge handler in the fixture. The app returned `merged` and reported the fork commit as the main sandbox head. An independent read of the CitC main ref returned its original commit and an empty tree. The original [regression](../../../../apps/sh/test/ChangesetStorageReceipt.test.ts) reproduced the failure by checking for the file on the destination. It exercises an explicit commit receipt, independently of the container’s post-commit hook.

Storage checks on the November 30 repair exercised concurrent writes to the source and destination, conflicting files, and a lost response after the database commit. CitC uses one conditional transaction for the default ref, shared sandbox mount and landing receipt. The [storage tests](../../../../apps/sh/test/ChangesetStorage.test.ts) checked both the in-memory implementation and SQLite. The [workerd recovery test](../../../../apps/sh/test/ChangesetFlowHostWorkerd.test.ts) terminated a local Durable Object after landing. A new incarnation completed the final step and the landing count stayed at one.

A local maintainer using the public HTTP endpoints landed changes on two forks from the same base. The destination contained both files. Replaying the first receipt preserved the second head. A later overlapping edit returned HTTP 409 and left the changeset open. The local browser also used **Merge to main**, then read back the file contents through Hub. Reloading the disposable Node server with the same database preserved the ref, tree, and receipt. GitHub publication, the container's post-commit hook, and deployment retain separate acceptance cases.

Review also found that missing hosted authentication bindings could enable the development sign-in path. The Alchemy stack now enables that path only in development. The Worker requires its signing secret, and missing hosted sign-in returns 503. A local router test verified that this configuration issues no cookie. This was a configuration failure case identified in source.

The terminal package passed 118 tests with the workerd case enabled and nine local Chromium checks. The browser run skipped two production-only cases and the separate hosted-waitlist database fixture. A second HTTP client exercised a parent and child changeset, disjoint edits from the same base, a conflicting edit, and an independent change to the default branch. Separate restart cases used both a repository with default branch `main` and a repository with default branch `trunk` and an unrelated ref named `main`.

## Explicit GitHub source addition

On November 30 a signed-in hosting operator explicitly added public `smithersai/hub` to a disposable local server. The imported default branch had the complete upstream Git tree `e79080d53316681d559f60fb1415983d5a6cb462` at commit `1c5be5f14245d04e025b9101648fb1e175f1be65`. A new fork mounted the same CitC revision. An independent Hub read returned all 1,110 bytes of `README.md` with Git blob ID `9821664c007f38f2ef4ffbff6c423302c2e3d3c3`.

Local Chromium exercised Add, reload during an unresolved import, retry after failure and a connected terminal after verified publication. HTTP tests covered a real localhost Git service, restart with the original pin, executable modes, binary content and symlink targets. An injected SQLite failure while writing the installation receipt left no repo, ACL, ref, commit or shared mount. The same request completed after a restart. The native SFS daemon also prefetched three files from a new fork over loopback and the cache bytes matched independently computed SHA-256 hashes. Production rollout and large-repository import remain open. An enumeration of `smithersai/smithers` contained 21,748 files and 2,322 directories. Two individual blobs also exceeded the per-file limit.

The final build passed 173 tests with native SFS and workerd enabled. The separate Playwright run passed nine local scenarios and skipped two production scenarios and the opt-in waitlist database check. A local workerd service with SQLite and R2 imported 100 files across 32 directories, exactly 4 MiB including a 1 MiB blob. Its receipt matched the complete 132-entry tree, and an independent read returned the expected file bytes. A final local replay of all public Hub blobs at the pinned revision reproduced the upstream tree. Hosted timing and resource limits still need deployment verification.

## Terminal daemon startup

The sandbox entrypoint passed `--foreground` to the pinned zmux 0.5.0 daemon. The actual Linux arm64 release returned exit 2 for that flag. The old shell entrypoint discarded the error and ran `sleep infinity`. A full native arm64 build also exposed a separate issue: the `TARGETARCH=amd64` default downloaded x86-64 tools into an arm64 image. The corrected image uses the build platform, checks the release archive SHA-256, starts the daemon under `tini` and surfaces startup failures.

The full Linux arm64 image on Docker and the full native Linux amd64 image on rootless Podman both passed the offline image smoke on November 30. All three zmux executables reported 0.5.0. The smoke requires a reachable daemon with client auto-spawning disabled. It checks the image architecture and the ELF machine type of all bundled native tools. Two independent clients send commands to the same named PTY and a third reads the result, verifying both `cd /tmp` and a shell variable survived. The hosted Worker’s WebSocket path still buffers input to a newline, spawns a process per command and keeps scrollback in Worker memory. Browser reattachment to a persistent PTY remains open.

## Remaining acceptance work

The release brief calls for repository hosting requests to go to a team-reviewed waitlist. The existing waitlist records deduplicated submissions in Postgres. Before the terminal route change, a POST with an empty body object reached the general sign-in gate for a visitor and returned route-not-found for a signed-in person. The terminal service now has forwarding code for the existing endpoint. Verify the deployed route, the explicit request control, and the server-side hosting decision separately. The personal Projects roster, workspace existence and waitlist position each answer a different question from hosting approval.

The original navigation regression observed a new sandbox and Hub record after the first visit. The repaired Chromium case signs in, opens an approved fixture, navigates to an unadded repository, reloads and compares both inventories. It also checks that the new page starts no sandbox request or terminal socket.

On November 30 a separate local Chromium run used the real hosted waitlist handler and an isolated Postgres schema. A signed-out visit and reload recorded zero submissions. Pressing the request button twice from separate fresh browser contexts returned the same position and produced exactly one row. Admission remained false after each receipt. On a disposable local server the actual CLI attach command exited with status 1 and the MCP open tool returned an error for an unadded repository. Both the sandbox inventory and the Hub repository inventory remained empty. After review fixes the terminal suite passed 75 checks and the local Chromium suite passed nine, with two production cases and the separate database fixture skipped by the default browser run. The local checks cover an authorized operator adding a public repo, trusted ownership of existing shared storage, and a guest forking the exact pinned commit after the default branch moved.

- Verify the production hosting list with a team member before rollout, then repeat the unadded and approved navigation checks on the deployed revision. Verify a known GitHub file and the pinned source revision on reopen.
- Verify container storage identity across driver/viewer changes and existing containers at rollout. Review of the November 29 Worker found an attachment could change the identity later selected for container storage. The review did not establish production misuse.
- Verify draft recovery through whole-container eviction and abrupt failure before an explicit flush.
- Verify a stateful terminal session across commands and reconnects. The current Worker buffers input up to a newline, executes a command in the container, and broadcasts output.
- After rollout, verify a maintainer’s merge on an approved disposable repository by independently reading the landed file from the default ref and a new fork. Exercise explicit GitHub publication separately with an authorized disposable remote and a verified pull-request receipt.

The live checks also exercised authenticated session lookup, main-sandbox drive refusal for a non-maintainer, fork cleanup, and MCP tool discovery. Full collaborative terminal, command-line attachment, changeset publication, and crash-recovery acceptance remain open.
