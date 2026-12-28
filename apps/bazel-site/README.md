# Smithers for Bazel engineers

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Map Bazel targets and build files to Smithers.</strong></p>

<p align="center">
  <a href="../../packages/smithers/build/README.md">Build library</a> ·
  <a href="../../packages/ci/docs/getting-started/quickstart.md">CI quickstart</a>
</p>

This unlisted marketing page is for direct sharing only. Keep it out of navigation, public links and sitemaps. Anyone with the URL can open it.

## Overview

The guide uses familiar Bazel concepts to explain how Smithers builds a target graph from TypeScript. Compare a BUILD file with `PACKAGE.ts`, then follow a target into CI to see how the same graph drives local and automated checks.

## Quickstart

From the repository root, check the guide’s links and serve the static page locally.

```sh
node --test apps/bazel-site/links.test.mjs
python3 -m http.server 5150 --bind 127.0.0.1 --directory apps/bazel-site/site
```

Open `http://127.0.0.1:5150/` and start with **How the concepts map**. Edit [the page](site/index.html) directly. Run `node apps/bazel-site/sync-paper.mjs` after changes to the shared Paper styles, product menu or Geist fonts. The page embeds both typefaces and their OFL license for offline reading. The [Worker](alchemy.run.ts) serves the files in `site/`.
