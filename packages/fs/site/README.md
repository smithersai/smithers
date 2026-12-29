# Grove site

A painted homepage, live agent connections and docs for **Grove** ([smithersai/sfs](https://github.com/smithersai/sfs) and `smthrs worktrees`).

```sh
node packages/fs/site/build.mjs
node --test packages/fs/site/site.browser.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory packages/fs/site/dist
```

| To change | Edit |
| --- | --- |
| Words and numbers | [content.mjs](content.mjs) |
| The prompt | [prompt.txt](prompt.txt) |
| The docs | [../docs](../docs) |

The numbers come from [`bench/results.md`](https://github.com/smithersai/sfs/blob/main/bench/results.md) in that repository. Change both together. The page says what Grove costs in time beside what it saves in disk. Keep it that way.

Only the manual quickstart installs the pinned revision in `content.mjs`. Before changing that revision, check that its `macOS workspace` workflow passed. The connection prompt must never ask an agent to install software or change local configuration.

The docs share the [CI site](../../ci/scripts/site) shell and typography. Screenshots go to `screenshots/`, which is not committed.

[Grove](https://grovefs.org) deploys via [alchemy.run.ts](alchemy.run.ts) with
`TREES_SITE_DOMAIN=grovefs.org`. The existing Worker also serves `www.grovefs.org`
and legacy links on `trees.smithers.sh`. Keep the Worker and stack IDs stable.

Run `node packages/fs/site/cards.mjs` after changing the lead, sprout mark or forest art.
Commit both generated PNGs in `art/`. Grove serves the link preview and home screen icon itself.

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

**Connect agent** copies an invitation for this tab. **View prompt** shows the
same text. If clipboard writing fails, select the prompt manually. A static
server offers the public guide instead.

1. Paste the invitation into Codex or another agent. The prompt includes the
   [pairing function](pair-client.mjs) for a persistent Node session. The agent
   needs no MCP installation, file changes or clipboard access.
2. The function creates a fresh random key locally and sends a pairing request
   to `/api/pair`. Grove sends a comparison code to both sides. The invitation
   and code grant no access. Pending requests expire after three minutes.
3. Compare the codes yourself, then select **Approve match**. Decline an
   unexpected request. Grove accepts decisions only from the authenticated
   browser for that specific code. An approved invitation cannot be reused.
4. The agent calls `get_grove_state` in the same process. If the process exits
   or the invitation was declined, use **New invite** and paste a fresh prompt.
   Refresh old tabs before pairing. Never reuse a prompt containing a private header.

Agents can also start with [the guide](https://grovefs.org/llms.txt) and call
`get_grove_state` at the public [MCP endpoint](https://grovefs.org/mcp) over
Streamable HTTP. The `create_grove_session` tool returns a one-time browser
link and a separate agent token. Keep both private.

The first paired `get_grove_state` closes the panel automatically. The tab stays
connected. Select **Agent connected** to reopen the session controls.

[worker.mjs](worker.mjs) pairs a browser WebSocket to its own Durable Object.
The browser keeps its own credential in tab-scoped session storage. For a
browser invitation the Worker keeps a digest of the agent key. The agent
uses its in-memory key to read the guide, check the current chapter or
request a chapter change. No repository access or command execution is exposed.
**New invite** revokes the previous agent and any pending request.
**Disconnect** revokes the whole session. Sessions expire after 24 hours.

Run the integration test against a Worker preview with the session and rate limit
bindings from [alchemy.run.ts](alchemy.run.ts). The test creates its own sessions,
verifies both directions, rotates the credential and disconnects.

```sh
GROVE_TEST_ORIGIN=https://your-worker-preview.example node --test packages/fs/site/pairing.browser.mjs
```

Ship the Worker and generated assets together. The build uses the agent marks
in `apps/patterns-site/site` alongside the shared fonts and site shell.

## Optional repo estimate

After pairing, the agent offers a read-only comparison. Approval covers running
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

Only paired agents can call `show_repo_estimate`. The Worker validates and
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

On grovefs.org, optional **Sign in** opens WorkOS AuthKit with GitHub and email.
The workspace loads before authentication. Local files stay in the tab even if
the identity service is unavailable. Account navigation is hidden while a
project is open to prevent losing edits. Grove uses a public WorkOS client. The
callback is https://grovefs.org/app/ and the sign-out destination is
https://grovefs.org/. The vendored browser SDK and its MIT license come from
the published @workos-inc/authkit-js 0.20.5 package (dist/index.mjs and LICENSE).
Configure providers in WorkOS. Do not add provider secrets to this application.

The browser preview reads local files selected by the user or a public repo
from GitHub. Forks share unchanged file objects in memory. Edits replace a
single object in the active branch and can be downloaded. Closing or refreshing
the tab discards the workspace. The existing Cloud terminal has its own sign-in
and authorization. No production Cloud permissions come from this preview.
