# Smithers Trees site

A static page and docs for **Smithers Trees** ([smithersai/sfs](https://github.com/smithersai/sfs) and `smthrs worktrees`).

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

The numbers come from [`bench/results.md`](https://github.com/smithersai/sfs/blob/main/bench/results.md) in that repository. Change both together. The page says what Smithers Trees costs in time beside what it saves in disk. Keep it that way.

The prompt and the quickstart install one pinned revision, `commit` in `content.mjs`. Before you move it, check that the `macOS workspace` workflow passed on the new one: the Linux jobs do not build this part of the program.

The shell, fonts and styles are those of the [CI site](../../ci/scripts/site). Screenshots go to `screenshots/`, which is not committed.

Deployed to `trees.smithers.sh` via [alchemy.run.ts](alchemy.run.ts) (`fs.smithers.sh` redirects to `@smthrs/fs` docs).

## Forest homepage

The Effect UI shell renders the product, install prompt and five chapters on the server.
[story.mjs](story.mjs) holds the chapter text and controls. [forest.js](forest.js)
draws windblown seeds and a branching mask over the paintings in [art](art/).
[forest.css](forest.css) sets the layout, including a separate portrait composition.
Newsreader and its license come from the [Factory site](../../../apps/factory-site/fonts).
The forest recording loads only when a visitor turns on sound. All assets are served locally.

To check a build, open the local URL above. Watch seeds reach the banks and the
forest grow. Move the pointer, pause and replay. Follow **Scroll to explore**
to the sea, then use the arrows to reach the present. **How it works** jumps to
both workspace modes. Verify that **Copy install prompt** copies the full
pinned prompt. Clipboard access needs localhost or HTTPS. If access is denied,
the page selects the text for manual copying.

With reduced motion, expect the finished painting on arrival and instant chapter
changes. With scripting off, expect a static page with readable chapters and
the complete prompt. The animation makes no changes to repository or browser
storage. Ship the generated HTML, fonts and art together. Restore the previous
static build together if a rollback is needed.

Chapter dates are approximate. See [Virginia Tech on early algae](https://news.vt.edu/articles/2020/02/science-billion_year_old_seaweed.html),
[the University of Hawaiʻi on land plants](https://manoa.hawaii.edu/exploringourfluidearth/biological/aquatic-plants-and-algae/evidence-common-ancestry-and-diversity),
[Cornell on Gilboa](https://alumni.cornell.edu/wp-content/uploads/2024/07/Geology-DRAFT-for-CAU-2024.pdf#page=28)
and [the Sam Noble Museum on seeds](https://samnoblemuseum.ou.edu/common-fossils-of-oklahoma/plant-fossils/green-plants/land-plants/seed-plants/).
The opening time-lapse is a visual introduction. The chronological story begins in water.
