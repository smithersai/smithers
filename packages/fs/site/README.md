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
