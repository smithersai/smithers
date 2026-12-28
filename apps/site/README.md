# Smithers docs

The site projects package references from their colocated `docs/` folders.
Edit the package source, or `docs/reference/api/index.mdx` for the package
index. Generated pages live under `src/content/docs/`.

Run from the repository root:

```sh
pnpm docs:sync
pnpm docs:check
pnpm exec smthrs docs //apps/site:docs
```

`pnpm --dir apps/site check:docs` also runs the site documentation contracts,
including the API and LLM inline-comment regression. The publication check
validates every `@smthrs/*` package in each install command.

Targets are cached by the files they declare, and an undeclared read is not an
error. When a page, script or suite reads a new file, declare it on the target
in `PACKAGE.ts`, and add each new suite to a target. `buildInputsTest` fails on
a suite no target runs, and on a file named by a relative path that the target
doesn't declare. It can't see a path a script builds from parts.

This site answers only the paths in `DOCS_SITE_PATHS` (`apps/mvp/src/pwa.ts`).
The app serves the rest of smithers.sh, so the build refuses a page or a
`_redirects` rule anywhere else.
