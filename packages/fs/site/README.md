# Grove site

A static page and docs for **Grove** ([smithersai/sfs](https://github.com/smithersai/sfs) and `smthrs worktrees`).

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

The prompt and the quickstart install one pinned revision, `commit` in `content.mjs`. Before you move it, check that the `macOS workspace` workflow passed on the new one: the Linux jobs do not build this part of the program.

The docs share the [CI site](../../ci/scripts/site) shell and typography. Screenshots go to `screenshots/`, which is not committed.

[Grove](https://grovefs.org) deploys via [alchemy.run.ts](alchemy.run.ts) with
`TREES_SITE_DOMAIN=grovefs.org`. The existing Worker also serves `www.grovefs.org`
and legacy links on `trees.smithers.sh`. Keep the Worker and stack IDs stable.

Run `node packages/fs/site/cards.mjs` after changing the lead, sprout mark or forest art.
Commit both generated PNGs in `art/`. Grove serves the link preview and home screen icon itself.

## Forest homepage

The Effect UI shell renders all five chapters and the install prompt at build time.
[story.mjs](story.mjs) holds the chapter text and controls. [forest.js](forest.js)
draws windblown seeds and a branching mask over the paintings in [art](art/).
[shoal.js](shoal.js) draws fish, moving light and bubbles in the first chapter.
[forest.css](forest.css) sets the layout, including a separate portrait composition.
Newsreader and its license come from the [Factory site](../../../apps/factory-site/fonts).
The forest recording loads only when a visitor turns on sound. All assets are served locally.

To check a build, open the local URL above. Watch seeds reach the banks and the
forest grow. Move the pointer, pause and replay. Follow **Scroll to explore**
or **How it works** to see separate branch folders, shared files, the three-agent
disk comparison and native Git worktrees. Move the pointer through a school of
fish or tap the water. The fish scatter and return, and bubbles rise from the
contact point. The pause controls on the cover and in the water stay in sync.
The last forest scene has the
quickstart and the install prompt. No separate product section follows it.

Verify that **View prompt** opens the pinned prompt, and that **Copy install
prompt** copies the same text. Clipboard access needs localhost or HTTPS.
If access is denied, the page opens and selects the prompt for manual copying.

With reduced motion, expect the finished painting on arrival and instant chapter
changes. With scripting off, expect a static page with readable chapters and
the complete prompt. The animation makes no changes to repository or browser
storage. Ship the generated HTML, fonts and art together. Restore the previous
static build together if a rollback is needed.
