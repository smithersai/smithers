# `smithers.sh` (`apps/sh`)

Minimal, terminal-first Smithers sandbox client and Cloudflare hub built on bleeding-edge **`@effect/ui`**, **`ghostty-effect`** (Ghostty `libghostty-vt` WASM in Effect/VibeLang), and **`@smithers/zmux-effect`** (`smithersai/zmux` Effect/VibeLang API).

## What it does

- **`smithers.sh` (`/`)** → the Smithers landing page; clicking **Get started for free** opens `/app` and **Explore live repo** opens `/smithersai/smithers`.
- **`smithers.sh/app`** → drops straight into a terminal in an empty sandbox.
- **`smithers.sh/<org>/<repo>`** → checks hosting approval. An unadded repository shows **Request to add**. An approved repository with no workspace shows **Add repo** to a signed-in hosting operator. Its terminal opens once the source files are ready.
- **Minimal left sidebar** — sandbox switcher, **Fork**, **Stacked Changesets** (create/stack/merge), single-driver/multi-viewer control badge, and GitHub sign-in / quota pill. Everything else is the terminal.
- **Permissions & quotas** — GitHub sign-in required. Only maintainers can drive/commit on `main` or merge changesets into `main`. Non-maintainers can view `main`, fork sandboxes, open empty sandboxes, and create stacked changesets within daily/active quotas.
- **Sandbox commits** — The post-commit hook attempts an SFS commit in the mounted repository. It records commit metadata in the app when its app credentials are available. The hook suppresses publication errors, so a successful local commit alone gives no publication receipt.
- **Single-driver multiplayer** — one principal drives (human today, `agent` principal built in for later), others watch live read-only. A reconnect to the same live terminal Worker receives its most recent 65,536 JavaScript string units of output. Worker hibernation clears that in-memory history.
- **Client-agnostic architecture** — the browser (`smithers.sh`), local CLI (`smithers-sh`), and bare-metal clients (`nyc-01`/`nyc-02`) speak the exact same `HubClient` + WebSocket protocol.
- **Bring Your Own Agent + Smithers Code Mode MCP** — run any agent inside the sandbox with preinstalled `smithers-mcp`, or attach an external agent to `/api/mcp` (`smithers_search` + `smithers_execute`).

## Changeset publication

Creating a changeset captures the committed file tree on its fork. A maintainer’s merge applies the captured changes to the current CitC default branch, preserves independent edits and advances the shared main mount. An overlapping edit or a changed source ref returns a conflict. A retry uses the stored landing receipt. The response identifies the source commit, landed commit and manifest. To verify the files, resolve the default ref and read its tree from the Hub.

The durable capture, land and finalize steps use `@smthrs/flow`, `@smthrs/plan` and the Node or Cloudflare host from the [library catalog](../../docs/libraries.md). Publishing to GitHub requires a separate explicit action. The terminal’s merge control publishes to CitC.

## Repository hosting requests

Visiting a repository URL checks `GET /api/repos/:org/:repo/admission`. The lookup reads the deployment’s team-approved public repository list, configured with `SH_PUBLIC_APPROVED_REPOSITORIES` as comma-separated `owner/repo` names. An empty list approves no repositories. Only put team-approved, publicly disclosable repositories here. A listing records permission to host that repository. The deployment separately names the operators allowed to initialize its storage in `SH_REPOSITORY_PROVISIONERS`. Both lists default to empty. Viewing a repository URL reads its status. On an approved repository, **Add repo** records the operator’s explicit request. The browser starts the import with the returned request ID. An existing workspace stays available, and its operator can select **Import source**. An import into existing storage requires an untouched bootstrap. A conflicting branch or an existing edit leaves the workspace intact.

| Action | HTTP request | Result |
| --- | --- | --- |
| View source status | `GET /api/repos/:org/:repo/source` | Current state, including an installed GitHub commit when available |
| Add repo | `POST /api/repos/:org/:repo/add` | Persisted request ID before any GitHub read |
| Start or resume | `POST /api/repos/:org/:repo/add/launch` with `{ "requestId": "…" }` | A verified source receipt or an actionable failure |

Source import uses the catalog’s `@smthrs/integrations` GitHub client and `@smthrs/flow` with its Node or Cloudflare runtime. It pins the public default-branch commit, verifies each Git blob and reconstructs the complete Git tree. The stored receipt identifies both the upstream commit and the CitC commit that a new fork mounts. Reloading only reads status. After an interrupted launch, the original operator can resume the same request. If that operator loses hosting authority, a current operator can explicitly start a fresh request.

The importer supports regular files, executable files and symlinks with UTF-8 targets. It refuses truncated trees, submodules and explicit empty subdirectories. The tested import envelope is 100 files, 32 subdirectories, 1 MiB per file and 4 MiB in total. GitHub’s anonymous request quota can stop an import earlier. The Smithers monorepo exceeds the current limits.

`POST /api/waitlist/join` forwards a hosting request to the existing waitlist service through the `CHAT_API` binding. Signed-out visitors can submit a repository URL. A submission receipt records a request for team review. A missing or unavailable binding returns HTTP 503. The Worker records a `sh_api.waitlist_proxy` span and counts requests by outcome in `smithers_sh_waitlist_requests`. See the [waitlist contract](../mvp/docs/features/waitlist.md).

## Existing terminal sessions

New containers reach Hub through the host binding scoped to their sandbox and mounted repository. Attaching a viewer keeps the same storage identity. An already-running container that uses the older credential receives HTTP 409 (`legacy_storage_session_requires_migration`) on execution. Preserve outstanding drafts and complete an operator-managed restart before accepting new commands there. A previously issued credential retains its original expiry. Changing the signing secret requires a separate operator decision because other Hub clients use it too.

## Run locally

Use `smithers-sh attach --repo owner/repo` for an existing repository. Request or add a new repository in the browser. An unsupported CLI command or malformed `--repo` exits before contacting the server.

```bash
# Terminal 1: start local / bare-metal hub (real shell sandboxes + WebSocket multiplayer + MCP)
pnpm --filter @smthrs/sh dev:server

# Terminal 2: start @effect/ui frontend
pnpm --filter @smthrs/sh dev

# Optional: attach from your local terminal or bare-metal host
node apps/sh/src/cli/main.ts attach --url http://127.0.0.1:8787 --token <token>
```

## Container terminal

The image entrypoint runs `zmuxd` under `tini`. The daemon owns each PTY, including the shell’s current directory and environment while the container is alive. The browser Worker currently launches one process per submitted line. Its browser session does not yet attach to this PTY.

To test a built image, run `apps/sh/scripts/test-terminal-image.sh IMAGE arm64` or use `amd64` for an x86-64 image. The check starts the actual image with networking disabled, verifies the native tools match the requested architecture, and opens the same shell from separate clients. Set `CONTAINER_ENGINE=podman` to use Podman.

## Verify & deploy

```bash
pnpm --filter @smthrs/sh typecheck
pnpm --filter @smthrs/sh test
FLOWS_WORKERD_SMOKE=1 pnpm --filter @smthrs/sh test  # Includes a real local Durable Object restart
SFS_NATIVE_SMOKE=1 pnpm --filter @smthrs/sh test      # Native sfs on PATH or SFS_NATIVE_BINARY
pnpm --filter @smthrs/sh e2e          # Real Chromium E2E against built SPA + local hub
pnpm --filter @smthrs/sh e2e:prod     # Real Chromium E2E against https://smithers.sh
pnpm --filter @smthrs/sh deploy       # Pre-deploy E2E -> Alchemy deploy -> Post-deploy live E2E
```
