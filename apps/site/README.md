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

The cached `//apps/site:build` target tracks the docs menu (`product-menu.js`),
the home page illustration (`flow-panorama.svg`) and the shared stylesheets
(`type.css` and `identity.css`) in `packages/smithers/ui/design`. It also tracks
both Geist fonts in `packages/ci/scripts/site/fonts` and screenshots in
`docs/app/images/*`.

When importing an asset from another package, declare its file path in the
build inputs in `PACKAGE.ts` and add it to `scripts/build-inputs.test.mjs`.
`buildInputsTest` checks that editing each asset changes the cache key and
restoring it brings back the original key.
