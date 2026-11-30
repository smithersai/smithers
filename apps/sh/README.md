# `smithers.sh` (`apps/sh`)

Minimal, terminal-first Smithers sandbox client and Cloudflare hub built on bleeding-edge **`@effect/ui`**, **`ghostty-effect`** (Ghostty `libghostty-vt` WASM in Effect/VibeLang), and **`@smithers/zmux-effect`** (`smithersai/zmux` Effect/VibeLang API).

## What it does

- **`smithers.sh` (`/`)** → the Smithers landing page; clicking **Get started for free** opens `/app` and **Explore live repo** opens `/smithersai/smithers`.
- **`smithers.sh/app`** → drops straight into a terminal in an empty sandbox.
- **`smithers.sh/<org>/<repo>`** → opens that repository's sandbox (`main` by default).
- **Minimal left sidebar** — sandbox switcher, **Fork**, **Stacked Changesets** (create/stack/merge), single-driver/multi-viewer control badge, and GitHub sign-in / quota pill. Everything else is the terminal.
- **Permissions & quotas** — GitHub sign-in required. Only maintainers can drive/commit on `main` or merge changesets into `main`. Non-maintainers can view `main`, fork sandboxes, open empty sandboxes, and create stacked changesets within daily/active quotas.
- **Commit in sandbox = commit on hub** — `infra/sandbox/smithers-hub-hook` pushes every git commit immediately into the hub sandbox & open changeset state.
- **Single-driver multiplayer** — one principal drives (human today, `agent` principal built in for later), others watch live read-only with lossless `zmux` replay.
- **Client-agnostic architecture** — the browser (`smithers.sh`), local CLI (`smithers-sh`), and bare-metal clients (`nyc-01`/`nyc-02`) speak the exact same `HubClient` + WebSocket protocol.
- **Bring Your Own Agent + Smithers Code Mode MCP** — run any agent inside the sandbox with preinstalled `smithers-mcp`, or attach an external agent to `/api/mcp` (`smithers_search` + `smithers_execute`).

## Repository hosting requests

`POST /api/waitlist/join` forwards a hosting request to the existing waitlist service through the `CHAT_API` binding. Signed-out visitors can submit a repository URL. A submission receipt records a request for team review. A missing or unavailable binding returns HTTP 503. The Worker records a `sh_api.waitlist_proxy` span and counts requests by outcome in `smithers_sh_waitlist_requests`. See the [waitlist contract](../mvp/docs/features/waitlist.md).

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
