# `smithers.sh` (`apps/sh`)

Minimal, terminal-first Smithers sandbox client and Cloudflare hub built on bleeding-edge **`@effect/ui`**, **`ghostty-effect`** (Ghostty `libghostty-vt` WASM in Effect/VibeLang), and **`@smithers/zmux-effect`** (`smithersai/zmux` Effect/VibeLang API).

## What it does

- **`smithers.sh` (`/`)** → the Smithers landing page; clicking **Get started for free** opens `/app` and **Explore live repo** opens `/smithersai/smithers`.
- **`smithers.sh/app`** → drops straight into a terminal in an empty sandbox.
- **`smithers.sh/<org>/<repo>`** → checks hosting approval. An unadded repository shows **Request to add**. An approved public repository opens its workspace after sign-in.
- **Minimal left sidebar** — sandbox switcher, **Fork**, **Stacked Changesets** (create/stack/merge), single-driver/multi-viewer control badge, and GitHub sign-in / quota pill. Everything else is the terminal.
- **Permissions & quotas** — GitHub sign-in required. Only maintainers can drive/commit on `main` or merge changesets into `main`. Non-maintainers can view `main`, fork sandboxes, open empty sandboxes, and create stacked changesets within daily/active quotas.
- **Sandbox commits** — The post-commit hook attempts an SFS commit in the mounted repository. It records commit metadata in the app when its app credentials are available. The hook suppresses publication errors, so a successful local commit alone gives no publication receipt.
- **Single-driver multiplayer** — one principal drives (human today, `agent` principal built in for later), others watch live read-only with lossless `zmux` replay.
- **Client-agnostic architecture** — the browser (`smithers.sh`), local CLI (`smithers-sh`), and bare-metal clients (`nyc-01`/`nyc-02`) speak the exact same `HubClient` + WebSocket protocol.
- **Bring Your Own Agent + Smithers Code Mode MCP** — run any agent inside the sandbox with preinstalled `smithers-mcp`, or attach an external agent to `/api/mcp` (`smithers_search` + `smithers_execute`).

## Changeset publication

The terminal app’s merge handler updates the changeset status and the main sandbox’s commit list. It has no call that advances the CitC default ref or sends a commit or pull request to GitHub. To verify publication today, read the destination ref and its file tree. The changeset status alone describes only the app record.

## Repository hosting requests

Visiting a repository URL checks `GET /api/repos/:org/:repo/admission`. The lookup reads the deployment’s team-approved public repository list, configured with `SH_PUBLIC_APPROVED_REPOSITORIES` as comma-separated `owner/repo` names. An empty list approves no repositories. Only put team-approved, publicly disclosable repositories here. A listing records permission to host that repository. The deployment separately names the operators allowed to initialize its storage in `SH_REPOSITORY_PROVISIONERS`. An operator creates the public Hub record explicitly with `POST /api/hub/v1/repos`. Opening a link never creates it. Both lists default to empty. GitHub source import and maintainer access have separate requirements.

`POST /api/waitlist/join` forwards a hosting request to the existing waitlist service through the `CHAT_API` binding. Signed-out visitors can submit a repository URL. A submission receipt records a request for team review. A missing or unavailable binding returns HTTP 503. The Worker records a `sh_api.waitlist_proxy` span and counts requests by outcome in `smithers_sh_waitlist_requests`. See the [waitlist contract](../mvp/docs/features/waitlist.md).

## Existing terminal sessions

New containers reach Hub through the host binding scoped to their sandbox and mounted repository. Attaching a viewer keeps the same storage identity. An already-running container that uses the older credential receives HTTP 409 (`legacy_storage_session_requires_migration`) on execution. Preserve outstanding drafts and complete an operator-managed restart before accepting new commands there. A previously issued credential retains its original expiry. Changing the signing secret requires a separate operator decision because other Hub clients use it too.

## Run locally

```bash
# Terminal 1: start local / bare-metal hub (real shell sandboxes + WebSocket multiplayer + MCP)
pnpm --filter @smthrs/sh dev:server

# Terminal 2: start @effect/ui frontend
pnpm --filter @smthrs/sh dev

# Optional: attach from your local terminal or bare-metal host
node apps/sh/src/cli/main.ts attach --url http://127.0.0.1:8787 --token <token>
```

## Verify & deploy

```bash
pnpm --filter @smthrs/sh typecheck
pnpm --filter @smthrs/sh test
pnpm --filter @smthrs/sh e2e          # Real Chromium E2E against built SPA + local hub
pnpm --filter @smthrs/sh e2e:prod     # Real Chromium E2E against https://smithers.sh
pnpm --filter @smthrs/sh deploy       # Pre-deploy E2E -> Alchemy deploy -> Post-deploy live E2E
```
