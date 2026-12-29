# Grove web workspace and site

[Grove’s browser workspace](https://grovefs.org/app/) ships to users and defines the product UX and behavior. This includes the onboarding experience the Mac app should match. The [homepage](https://grovefs.org/) is a separate introduction and guided tour.

## Two interfaces, web first

Design and review changes on the web first. The web target is a standard TypeScript app. Today's implementation uses JavaScript modules and CSS. Start at [portal.js](portal.js), [workspace.mjs](workspace.mjs) and [browser.mjs](browser.mjs). The native app is a separate, optimized Rust and GPUI client over the Zig core. Its views are not the browser implementation. Parity is a goal to verify for each change.

Build the web reference from the repository root after installing workspace dependencies.

```sh
node packages/fs/site/build.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory packages/fs/site/dist
```

Open [the local workspace](http://127.0.0.1:8080/app/) directly. The static server exercises unpaired onboarding and file editing. Run the [automated checks](#testing) for the local Worker, WebSocket and pairing paths. Use the shipping URL for final web review.

### Example handoff to native

1. Capture the empty workspace at 1280 × 780 and 390 × 780 logical pixels. Use **Choose a folder** with keyboard and pointer. Expand **Advanced**, check public GitHub import, then collapse it. Capture both states. Check invalid input, recovery and focus. Repeat with an agent connected when relevant.
2. Open a disposable folder containing only README.md with the four UTF-8 bytes “seed” and no newline. Fork a branch and observe 4 B used and 4 B saved. Replace its text with “oak”. Expect 7 B used and 0 B saved. Switch back and confirm the original contents. Expand the meter and compare the breakdown.
3. After deployment, hand off the exact web commit and URL, screenshots, dimensions, inputs and outcomes to the native owner in smithersai/hub under grove/desktop. Repeat the scenario at comparable window sizes. Compare layout, wording, controls, transitions, focus, errors and state changes side by side. Report unsupported steps as gaps.
4. Record the reason for each intentional difference, such as a native folder picker, persistent local work, Git permissions or a different storage scope. Keep native performance and OS integration. Differences in capability do not justify unrelated design drift.

## Public project

The homepage star and documentation header lead to [smithersai/grove](https://github.com/smithersai/grove). Its README contains the first browser exercise and links to the implementations. Keep the four-byte example aligned with the browser workspace. Verify the public README and links without signing in before changing the destination. SFS installation, implementation and benchmark links belong to [smithersai/sfs](https://github.com/smithersai/sfs).

## Site files

| To change | Edit |
| --- | --- |
| Words and numbers | [content.mjs](content.mjs) |
| The prompt | [prompt.txt](prompt.txt) |
| The docs | [../docs](../docs) |

The numbers come from [`bench/results.md`](https://github.com/smithersai/sfs/blob/main/bench/results.md) in that repository. Change both together. The page says what Grove costs in time beside what it saves in disk. Keep it that way.

Only the manual quickstart installs the pinned revision in `content.mjs`. Before changing that revision, check that its `macOS workspace` workflow passed. The hosted connection prompt requests only the project’s remote MCP configuration and browser OAuth. It never contains executable code or private credentials.

The docs share the [CI site](../../ci/scripts/site) shell and typography. Screenshots go to `screenshots/`, which is not committed.

[Grove](https://grovefs.org) deploys via [alchemy.run.ts](alchemy.run.ts) with
`TREES_SITE_DOMAIN=grovefs.org`. The existing Worker also serves `www.grovefs.org`
and legacy links on `trees.smithers.sh`. Keep the Worker and stack IDs stable.

Run `node packages/fs/site/cards.mjs` after changing the lead, sprout mark or forest art.
Commit both generated PNGs in `art/`. Grove serves the link preview and home screen icon itself.

## Testing

Run the same checks as the Design workflow from the repository root after
installing the workspace dependencies. Install Chromium once per Playwright version.

```sh
pnpm exec playwright install --only-shell chromium
bash packages/fs/site/check.sh
```

The check builds the site, requires 100% line, branch and function coverage in
`agent.mjs`, `oauth.mjs` and `storage.mjs`, and exercises the comparison script in temporary Git
repositories. Chromium tests cover the homepage, pairing and browser workspace.
They use a local Worker, temporary signing keys and disposable files. The workspace
tests control GitHub responses to reproduce delays and errors without network access.

After a build, run just the Playwright specs with the first command below. The
second explicitly targets the public workspace for a post-deploy check. It uses
synthetic files and skips pairing. Neither command needs a live account.

```sh
pnpm exec playwright test --config packages/fs/site/playwright.config.mjs
GROVE_LIVE=1 pnpm exec playwright test --config packages/fs/site/playwright.config.mjs workspace.spec.mjs
```

## Forest homepage

The Effect UI shell renders all five chapters and the agent picker at build time.
[story.mjs](story.mjs) holds the chapter text and controls. [forest.js](forest.js)
draws windblown seeds and a branching mask over the paintings in [art](art/).
[shoal.js](shoal.js) draws fish, moving light and bubbles in the first chapter.
[forest.css](forest.css) sets the layout, including a separate portrait composition.
Newsreader and its license come from the [Factory site](../../../apps/factory-site/fonts).
[diagrams.mjs](diagrams.mjs) draws the SVG stems, moving highlights, folders
and fern fronds around the painted sprites. The frond lengths use the measured
bytes in [content.mjs](content.mjs). All assets are served locally. The page is silent.

To check a build, open the local URL above. Watch seeds reach the banks and the
forest grow. Click or tap the painting to scatter seeds. Scroll partway down and
back up to see the pond blend into the underwater scene. Follow **Scroll to explore**
to see file systems bloom on a laptop, in the cloud and in a browser. Scroll on
for shared files, the three-agent disk comparison and native Git worktrees. Move the pointer through a school of
fish or tap the water. Ripples spread, bubbles rise and nearby fish dart away
before returning to the school. The pause button in the water stops motion
throughout the page.

Choose **Edit utils.ts** to split the roots, then **Undo edit** to share the
file again. This changes the illustration only. The last forest scene has the quickstart and another
**Connect agent** button. With reduced motion, the finished painting and text
appear immediately. Without JavaScript, the agent guide and chapters still work.

## Agent pairing

**Connect agent** shows two explicit options. Opening the picker starts neither a local connection nor a new hosted session. The public [setup guide](../docs/mcp.md) covers prerequisites, consent and recovery.

### This computer

[grove-local.mjs](grove-local.mjs) is a single reviewed file, served unchanged. Use Bun 1.4.1 and a client with stdio MCP support. Invoke it in a trusted directory. The helper has no imports, subprocesses or file APIs. The OS still grants the Bun process ordinary user privileges. Local pairing is a limited presentation channel, separate from a native file agent. Only the MCP client has the subprocess's stdio pipe. No private header, OAuth credential or file selection is needed.

Only start_local_pairing binds an ephemeral port on 127.0.0.1. One request from an allowed Grove origin with the exact host, path and WebSocket subprotocol can claim that listener. Origin validation protects browser use. The trust boundary includes the local computer and agent process. The short public code lets the user compare both ends. It cannot be presented to obtain a grant. Approval is bound to that socket. A declined, expired or closed socket needs a new invitation. The server checks expiry at each action. The browser independently restricts messages to known sections and short plain captions. No storage, file, branch, repo or account context is included. A local model is needed to keep the agent's own traffic offline.

### Grove Cloud

**Grove Cloud** offers the [hosted prompt](prompt.txt). The agent adds
[the remote server](https://grovefs.org/mcp) to the project and opens its
built-in browser login. See the [setup guide](../docs/mcp.md). The public
[agent guide](https://grovefs.org/llms.txt) works without an account.

WorkOS Connect issues access tokens for the exact resource
`https://grovefs.org/mcp`. In Grove production, enable Client ID Metadata
Documents and Dynamic Client Registration. Use that URI as the default resource
for clients that omit the resource parameter. [oauth.mjs](oauth.mjs) serves
protected resource metadata at the root and MCP path and verifies each request
against the pinned AuthKit issuer and JWKS. The client manages OAuth credentials.
Login alone grants no control over a tab or its files.

1. The browser keeps a tab credential in session storage. The invitation in
   the prompt identifies this tab and grants no access. For a new tab the
   authenticated `create_grove_session` tool returns a single-use browser link
   that must be claimed within three minutes.
2. The agent requests approval with `connect_grove` for an existing invitation.
   Either direction returns a tab ID and comparison code. The user compares
   the codes and selects **Approve match**. Requests expire in three minutes.
3. The agent passes `tab` to `get_grove_state` and subsequent tools. The panel
   closes when the pairing is confirmed. **Agent connected** reopens controls.
   The Worker binds the tab to a digest of the OAuth user, client, organization
   and consent. A renewed access token for that grant keeps working.
4. **New invite** revokes existing approval. **Disconnect** ends the tab
   session. Sessions expire after 24 hours. To revoke OAuth separately, use the
   MCP client's logout control. Refresh tabs using older prompts before pairing.

Run the integration test locally after building the site. Miniflare uses an
ephemeral test signing key and intercepts only the verification key request.
No live account or application credentials are needed.

```sh
node --test packages/fs/site/pairing.browser.mjs
```

Ship the Worker and generated assets together. The build uses the agent marks
in `apps/patterns-site/site` alongside the shared fonts and site shell.

## Browser storage

Read [Storage and sharing](../docs/storage.md) before changing workspace behavior. Keep the tab meter, optional agent estimate and Hono disk benchmark separate. [storage.mjs](storage.mjs) counts references on import, fork and replacement. Only the selected preview and edits supply bytes for local identity matching. Never send file identities, paths, contents or tab totals with connection state. Exercise offline, paired and unpaired flows with disposable projects.

## Optional repo estimate

After hosted pairing, the agent may offer a read-only comparison. Approval covers running
the reviewed [compare.py](compare.py) in the chosen Git repo and sending the
result to that tab. Run with Python 3.9+ and Git. Use `--anonymous` for numbered
labels. The script uses local Git metadata, never switches branches and makes
no network requests.

The check uses the current branch, then recent local checkouts, then recently
committed local branches, up to three. One branch models three agents starting
from the same snapshot. `fullBytes` sums committed blob sizes across those
snapshots. `sharedBytes` counts each distinct blob once. The difference estimates
the potential savings in file content. Physical disk allocation, Git storage,
uncommitted changes, dependency installs and build outputs are outside this
comparison. The original Hono result is a separate benchmark.

Only hosted, paired agents can call `show_repo_estimate`. The Worker validates and
relays up to three labels and the two byte counts to the live browser. The
results stay out of durable and browser storage. **Clear result**, reloading,
creating a new invite or disconnecting restores the Hono example.

Run `python3 -I packages/fs/site/compare.test.py` for a disposable Git fixture.
The browser tests cover display and reset. The integration test also checks
permission and input bounds using synthetic data.

## Browser workspace

After pairing, either **Enter Grove** button or the paired `enter_grove` tool opens
`/app/`. The camera passes through the canopy. Reduced motion skips the transition.
Use the small **Agent connected** control to manage the session. A paired guide
can scroll to a chapter, add a temporary plain-text caption with
`show_subtitle`, or dismiss it with `clear_subtitle`. Captions are capped at 180
characters. Account data and file contents do not cross the pairing channel.

Open [/app/](https://grovefs.org/app/) directly, or select **Open workspace
without an agent** in the connection panel. The browser workspace starts without
a login or a paired agent. **Connect agent** is also available inside it.

The browser workspace loads without calling an identity provider. GitHub and
email login appear during the agent's OAuth flow, outside the workspace.

The browser preview reads local files selected by the user or a public repo
from GitHub. Forks share unchanged file objects in memory. Edits replace a
single object in the active branch and can be downloaded. Closing or refreshing
the tab discards the workspace. **Choose a folder** opens the local picker immediately.
**Advanced** reveals the optional public GitHub import. Cloud access remains separate from this preview.

## Shared productivity controls

Browse [Grove components](https://grovefs.org/components/) without an account. See [usage, tokens and inventory](CONTROLS.md). After building the site, the same server as /app/ also serves /components/. Use the real application for workflow review. The example gallery is self-contained.

Web-first review applies to shared productivity experiences. The homepage illustrations are web artwork. The future multiplayer 3D world is native-only. In engine research compare native hardware coverage, frame times, visual fidelity, memory, download size, tooling and integration with the native app. No browser target or in-browser switch is planned. No engine decision is recorded here.

### Import and read recovery

**Choose a folder** uses a browser picker and reads previews locally. **Advanced** sends the chosen repository name and tree and blob requests directly to GitHub without credentials. Its tree and new blob reads need network access. Files already replaced by edits are in-memory blobs. The browser never pushes those changes. A failed preview can be retried without reimporting the project. Avoid reloading a tab with edits.

[github.mjs](github.mjs) distinguishes network, request limits, public visibility and service errors. Display only known causes. GitHub may return a 404 for a repository unavailable to anonymous users. Show the later applicable reset or retry time in local time when exposed. Never copy a response body into the page. The tests in github.test.mjs and workspace.spec.mjs simulate failed public requests and lost local access, then check retry, privacy and intact edits.

## Local-first checklist

For every feature, explain connectivity and data use before opt-in. Document the mode, prerequisites, transfer, offline behavior and recovery test. Keep shared productivity UX web first and preserve the native client's platform capabilities.

| Feature and prerequisites | What leaves the device | Offline and verification |
| --- | --- | --- |
| Browser shell and component gallery | Static page and asset requests on first load. Production hosting may also collect page performance metrics. | Load /app/ first. No offline cold start is promised. Run components.spec.mjs and workspace.spec.mjs. |
| User-selected folder, edits, forks, storage meter and individual downloads | No selected files, edits, paths or totals sent by Grove | Work in the loaded tab without login or pairing. Check folder selection, failed local reads and edits offline. Save downloads before reloading. |
| Optional public GitHub import | Anonymous owner, repository, tree and selected blob requests directly to GitHub. No edits or Grove credential. | Network needed for new reads. Mock access denial, throttling, missing sizes and recovery in workspace.spec.mjs. |
| This computer | After downloading the helper, the only Grove pairing traffic is between the same machine's tab and stdio helper. No model is bundled. | Requires a trusted desktop, Bun, a local MCP client and browser loopback permission. Test with local.spec.mjs. No cloud fallback. |
| Grove Cloud pairing | Grove handles hosted invitations, OAuth, tab state and guide actions. Repo estimate labels and sizes require separate permission. | Needs the relay and sign-in. The open workspace remains usable when disconnected. Run pairing.browser.mjs and pairing.spec.mjs with local credentials. |
| Agent or model provider | An external provider may receive conversation and tool context under the client's settings. | Choose a fully local agent and model for offline inference. Pairing tests use a local client without a model. |
| Remote Git, collaboration and sync | Optional network operations use the selected remote or authorized service. The browser preview has no branch publishing or team sync. | Local forks never require a remote. Verify isolation and the absence of uploads with disposable fixtures. See [Storage](../docs/storage.md) for other clients. |

Use the built [helper](grove-local.mjs) with a supported desktop browser at a production HTTPS origin. This version accepts grovefs.org, www.grovefs.org and trees.smithers.sh. The plain HTTP development server is for workspace work. The local MCP tests serve the build at the exact HTTPS origin inside an isolated browser context. Do not relax the origin check for testing. Run from the repo root with Bun on PATH.

```sh
node packages/fs/site/build.mjs
pnpm exec playwright test --config packages/fs/site/playwright.config.mjs local.spec.mjs
GROVE_LIVE=1 pnpm exec playwright test --config packages/fs/site/playwright.config.mjs local.spec.mjs
```

The second test run loads public assets into a new browser context and uses the local reviewed helper. Both runs deny hosted session and auth requests, use normal browser permission handling and exercise real loopback traffic. The loaded workspace works without cloud services. A first transition from the marketing page may still require fetching the workspace assets. Chromium is covered. Test other browsers before claiming support.
