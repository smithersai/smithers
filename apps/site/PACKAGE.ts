/**
 * Targets for the smithers.sh pages the app does not serve: the Starlight
 * documentation under /docs, the release changelogs under /changelogs, the
 * /demo request page and the legal pages; and the docs redirect Worker in
 * docs-redirect/, which answers the retired `<slug>.smithers.sh` docs sites.
 *
 * The recordings in public/media are not built: `scripts/record-tape.sh` runs
 * real flows through vhs. It needs a provider and a display, so it is not a
 * target; the build ships whatever recordings the tree carries.
 *
 * @since 1.0.0
 */
import { Smithers } from "@smthrs/targets"
import { existsSync } from "node:fs"
import { Package as repoTargetsPackage } from "../../packages/repo-targets/PACKAGE.ts"
import { libraryPackages, workspacePackages } from "../../packages/repo-targets/scripts/workspace-packages.mjs"
import { WorkspaceSources } from "../../packages/repo-targets/src/index.ts"
import { Package as targetsPackage } from "../../packages/smithers/build/targets/PACKAGE.ts"
import { Package as enginePackage } from "../../packages/smithers/flows/engine/PACKAGE.ts"
import { Package as flowPackage } from "../../packages/smithers/flows/flow/PACKAGE.ts"
import { Package as platformBunPackage } from "../../packages/smithers/flows/platform-bun/PACKAGE.ts"
import { Package as cliPackage } from "../../packages/smithers/PACKAGE.ts"
import { Package as mvpPackage } from "../mvp/PACKAGE.ts"

const cwd = "apps/site"

/** The product docs pages, diagrams, and toc.ts that sync-app-docs.mjs projects onto /docs. */
const appDocsInputs = [
  Smithers.glob("docs/app/pages/*.md"),
  Smithers.glob("docs/app/diagrams/*"),
  Smithers.file("docs/app/toc.ts")
]

/** The docs screenshots app-docs-integration.mjs publishes at /images/docs/. */
const appDocsImages = Smithers.glob("docs/app/images/*")

const supportDocs = Smithers.Generate({
  summary: "Project the RC support reference and entry pages from colocated docs.",
  script: Smithers.file("scripts/sync-support-docs.mjs"),
  data: [Smithers.glob("docs/**/*")],
  changes: [
    "src/content/docs/docs/reference/api/index.mdx",
    "src/content/docs/docs/installation.mdx",
    "src/content/docs/changelogs/1.0.0-rc.0.mdx"
  ]
})

/**
 * The product docs (docs/app, mvp.md M-35) on smithers.sh/docs: one Starlight
 * page per toc.ts page (`welcome` at /docs/), its Markdown copy at
 * /docs/<slug>.md, and the sidebar astro.config.mjs reads. The screenshots are
 * not projected: the build copies them from docs/app/images (`build`).
 */
const appDocs = Smithers.Generate({
  summary:
    "Project the docs pages, their Markdown copies, and the docs sidebar from apps/site/docs/app; check drift under lint.",
  script: Smithers.file("scripts/sync-app-docs.mjs"),
  data: [...appDocsInputs, appDocsImages, Smithers.file("scripts/docs-text.mjs")],
  changes: ["src/content/docs/docs/*.md", "public/docs/*.md", "src/data/docs-sidebar.json"]
})

/** The pages, docs content, components, layouts, styles, scripts, public assets, Astro config, and tsconfig. */
const sources = [
  Smithers.glob("//apps/site/src/**/*"),
  Smithers.glob("//apps/site/docs/app/diagrams/*"),
  Smithers.glob("//apps/site/scripts/**/*"),
  Smithers.glob("//apps/site/public/**/*"),
  Smithers.file("//apps/site/astro.config.mjs"),
  Smithers.file("//apps/site/package.json"),
  Smithers.file("//apps/site/tsconfig.json")
]

/** What a script that imports site-routes.mjs reads: the app's own list of the paths this site serves. */
const siteRoutes = [Smithers.file("scripts/site-routes.mjs"), Smithers.file("//apps/mvp/src/pwa.ts")]

/** Package metadata used by documentation projections. */
const docsKit = Smithers.Filegroup({
  srcs: [
    Smithers.file("//.smithers/flows/docs-sync/package-docs.mjs"),
    Smithers.file("//packages/repo-targets/scripts/workspace-packages.mjs"),
    Smithers.file("//packages/repo-targets/scripts/workspace-root.mjs"),
    Smithers.file("//pnpm-workspace.yaml"),
    ...workspacePackages().map(({ dir }) => Smithers.file(`//${dir}/package.json`))
  ],
  cwd
})

/** The release roster, pack-release.mjs, and what it imports. */
const releaseRoster = Smithers.Filegroup({
  srcs: [
    ...[
      "build-release",
      "pack-release",
      "packed-export-targets",
      "private-vibe-runtime",
      "publish-release",
      "published-packages",
      "release-native-helpers"
    ].map((name) => Smithers.file(`//.smithers/flows/release/${name}.mjs`)),
    Smithers.file("//packages/smithers/bin/affected/package.json"),
    Smithers.file("//packages/smithers/build/build-cli/scripts/build-observe.mjs"),
    Smithers.file("//packages/smithers/build/build-cli/src/internal/RecordedCalls.ts"),
    docsKit
  ],
  cwd
})

/** What running the source CLI loads: its sources, and those of every workspace package it reaches. */
const cliRuntime = [
  cliPackage.docsSources,
  Smithers.Filegroup({ cwd: "packages/smithers", srcs: [Smithers.glob("src/**/*.{json,vibe}")] }),
  ...Object.values(WorkspaceSources({ cwd: "packages/smithers" }))
]

/** `astro check`: the pages, components and scripts typecheck against the package tsconfig. */
const check = Smithers.ToolRun({
  command: "pnpm",
  args: ["run", "check"],
  inputs: sources,
  cwd
}).provide(docsKit)

/**
 * Build the site and verify its links against the CLI and release changelog.
 * scripts/app-docs-integration.mjs copies the docs screenshots from
 * docs/app/images into dist/images/docs.
 */
const build = Smithers.ToolBuild({
  tool: "astro",
  command: "pnpm",
  args: ["run", "build"],
  inputs: [
    ...sources,
    appDocsImages,
    Smithers.file("//CHANGELOG.md"),
    ...siteRoutes,
    // The pages load the shared menu, styles and fonts from outside the site package.
    Smithers.file("//packages/smithers/ui/design/product-menu.js"),
    Smithers.file("//packages/smithers/ui/design/type.css"),
    Smithers.file("//packages/smithers/ui/design/identity.css"),
    Smithers.file("//packages/ci/scripts/site/fonts/Geist.woff2"),
    Smithers.file("//packages/ci/scripts/site/fonts/GeistMono.woff2")
  ],
  outputs: ["dist"],
  env: {},
  cache: true,
  cwd
}).provide(cliPackage.docsSources, docsKit)

// --- reference docs pipeline ----------------------------------------------
// Generated reference pages. Each documented package writes its own
// `docs/reference/*.md` (its `referenceDocs` Agent.Diff target); this target
// is the deterministic ingest that copies them into
// src/content/docs/docs/reference/<area>/ with Starlight frontmatter. The
// committed copy is the cache: `smithers-build lint //apps/site:referenceIngest`
// fails on drift, `smithers-build target //apps/site:referenceIngest --write`
// applies. The data edges are the packages' `referencePages` filegroups, not
// their agent targets, so no verb here ever spawns a model.
const referenceIngest = Smithers.Generate({
  summary: "Copy colocated package reference pages into the docs tree; check drift under lint.",
  script: Smithers.file("scripts/ingest-reference.mjs"),
  data: [docsKit, flowPackage.referencePages, enginePackage.referencePages, targetsPackage.referencePages],
  changes: ["src/content/docs/docs/reference/api/**"]
})
// --- end reference docs pipeline ------------------------------------------

// --- CLI data --------------------------------------------------------------
// The CLI facts the docs quote instead of retyping: verbatim `--help` for
// every verb and subcommand, the version pins, the removed-command anchor
// contract (every `smithers.sh/migration/1.0#<anchor>` the binary links), and
// the migration guide those links land on. The script writes the guide from
// the CLI package's docs/migration.md with one table row per removed command,
// so `smithers-build lint //apps/site:cliData` fails the moment a removed
// verb, a help string, or the guide moves without the site.
const cliData = Smithers.Generate({
  summary:
    "Regenerate CLI help captures, version pins, and the removed-command anchor contract; check drift under lint.",
  script: Smithers.file("scripts/gen-cli-data.mjs"),
  data: [
    ...cliRuntime,
    Smithers.file("src/data/migration-paths.json"),
    Smithers.file("scripts/migration-guide.mjs")
  ],
  changes: [
    "src/data/versions.json",
    "src/data/cli-commands.json",
    "src/data/cli-reference-extra.json",
    "src/data/removed-commands.json",
    "src/data/help/**",
    "src/pages/migration/1.0.md"
  ]
})
// --- end CLI data ----------------------------------------------------------

/**
 * The CLI reference at /docs/reference/cli/ and its Markdown copy, rendered
 * from the command manifest and help captures `cliData` writes, with TUI
 * guidance from the CLI package. A help capture that disagrees with the manifest
 * fails the generator rather than publishing.
 */
const cliReferenceInputs = [
  Smithers.file("src/data/cli-commands.json"),
  Smithers.file("src/data/cli-reference-extra.json"),
  Smithers.file("//packages/smithers/docs/reference/cli/tui.md"),
  Smithers.glob("src/data/help/**/*.txt")
]

const cliReference = Smithers.Generate({
  summary:
    "Render the CLI reference page and its Markdown copy from the captured command manifest and help; check drift under lint.",
  script: Smithers.file("scripts/gen-cli-reference.mjs"),
  data: cliReferenceInputs,
  changes: ["src/content/docs/docs/reference/cli.md", "public/docs/reference/cli.md"]
})

/** The CLI data generator: captures, removal of stale ones, and a failed run that leaves the tree alone. */
const cliDataTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/gen-cli-data.test.mjs",
  data: [
    ...cliRuntime,
    Smithers.file("scripts/gen-cli-data.mjs"),
    Smithers.file("scripts/gen-cli-data.test.mjs"),
    Smithers.file("scripts/migration-guide.mjs"),
    Smithers.file("src/data/migration-paths.json")
  ]
})

/** The CLI reference generator: fixture help and manifest in, Markdown sections out, plus write, check and drift. */
const cliReferenceTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/gen-cli-reference.test.mjs",
  data: [
    Smithers.file("scripts/gen-cli-reference.mjs"),
    Smithers.file("scripts/gen-cli-reference.test.mjs"),
    Smithers.file("//packages/smithers/docs/save-as-flow.md"),
    ...cliReferenceInputs
  ]
})

/** Published docs against the source they describe. */
const docsRegressionTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/regressions/*.test.mjs",
  data: [
    Smithers.glob("scripts/regressions/*.test.mjs"),
    ...["terms", "privacy", "refunds"].map((name) => Smithers.file(`src/pages/${name}.md`)),
    Smithers.file("scripts/gen-cli-reference.mjs"),
    Smithers.file("scripts/sync-app-docs.mjs"),
    Smithers.file("scripts/docs-text.mjs"),
    Smithers.file("src/data/cli-commands.json"),
    Smithers.file("src/data/cli-reference-extra.json"),
    Smithers.glob("src/data/help/**/*.txt"),
    Smithers.glob("docs/app/**/*.md"),
    Smithers.glob("docs/app/diagrams/*"),
    Smithers.file("docs/app/toc.ts"),
    Smithers.file("src/styles/starlight.css"),
    Smithers.file("//packages/smithers/docs/reference/cli/tui.md"),
    Smithers.file("//apps/mvp/src/flows/registry.vibe"),
    Smithers.file("//apps/mvp/src/screens/settings/SettingsScreen.tsx")
  ]
})

/**
 * The install commands the guides show, run against npm. The registry is an
 * input no key covers, so a verdict is never reused. The suites' deadlines
 * leave room for a runner that shares its cores with the rest of the lane.
 */
const publishedInstallTest = Smithers.NodeTest({
  runner: Smithers.testRunner([
    Smithers.file("//apps/site/scripts/npm/published-cli-types.test.mjs"),
    Smithers.file("//apps/site/scripts/npm/published-quickstart.test.mjs")
  ]),
  srcs: [
    Smithers.file("//packages/smithers/docs/installation.md"),
    Smithers.file("//packages/smithers/flows/docs/quickstart.md")
  ],
  cache: false
})

/** Every library's colocated API page. A new page becomes an input when the graph next loads. */
const packageApiPages = libraryPackages()
  .map(({ dir }) => `${dir}/docs/api.md`)
  .filter((path) => existsSync(new URL(`../../${path}`, import.meta.url)))
  .map((path) => Smithers.file(`//${path}`))

/**
 * One API reference page per published package, stitched from its colocated
 * docs/api.md. ingest-reference.mjs owns the flow, engine and targets pages
 * through `referenceIngest`, and the sync script skips those slugs.
 */
const apiDocs = Smithers.Generate({
  summary: "Stitch every published package's docs/api.md into a reference page; check drift under lint.",
  script: Smithers.file("scripts/sync-api-docs.mjs"),
  data: [Smithers.file("scripts/docs-text.mjs"), docsKit, ...packageApiPages],
  changes: ["src/content/docs/docs/reference/api/*.mdx"]
})

/**
 * The compact agent index and full plain-text documentation bundle. Both read
 * the same project.json description as the rendered site and root README, so
 * the machine-facing one-sentence explanation cannot drift either.
 */
const llms = Smithers.Generate({
  summary: "Generate the compact and full LLM documentation bundles; check drift under lint.",
  script: Smithers.file("scripts/generate-llms.mjs"),
  data: [
    Smithers.glob("src/content/docs/**/*.mdx"),
    Smithers.glob("src/content/docs/**/*.md"),
    Smithers.glob("docs/app/diagrams/*"),
    Smithers.glob("public/docs/**/*.md"),
    Smithers.file("src/data/docs-sidebar.json"),
    Smithers.file("src/data/project.json"),
    Smithers.file("src/data/versions.json"),
    Smithers.glob("src/data/help/**/*.txt"),
    Smithers.file("scripts/docs-text.mjs"),
    Smithers.file("//packages/smithers/docs/guides/change-code.md"),
    docsKit
  ],
  changes: ["public/llms.txt", "public/llms-full.txt"]
})

/** What check-docs.mjs reads: every authored page, the package catalog and the paths the site answers. */
const docsLintInputs = [
  Smithers.glob("//apps/site/src/content/**/*"),
  Smithers.glob("//apps/site/src/pages/**/*"),
  Smithers.file("//apps/site/src/data/versions.json"),
  Smithers.file("//apps/site/public/_redirects"),
  Smithers.file("//apps/site/scripts/check-docs.mjs"),
  Smithers.file("//apps/site/scripts/catalog-publication.mjs"),
  Smithers.file("//apps/site/scripts/app-docs-integration.mjs"),
  Smithers.file("//apps/site/scripts/sync-app-docs.mjs"),
  Smithers.file("//apps/site/scripts/docs-text.mjs"),
  ...siteRoutes,
  releaseRoster,
  // The screenshots a page shows are checked against docs/app/images.
  ...appDocsInputs,
  appDocsImages
]

/**
 * Checks documentation text extraction, the docs source rules, and built
 * release URLs, including the sitemap, redirects and migration anchors, and
 * where site copy says a repository's flows live (M-49).
 */
const docsTextTest = Smithers.Shell.Test({
  shell:
    "node --test --test-concurrency=1 apps/site/scripts/docs-text.test.mjs apps/site/scripts/inline-comment.test.mjs apps/site/scripts/check-docs.test.mjs apps/site/scripts/site-routes.test.mjs apps/site/scripts/built-site.test.mjs apps/site/scripts/filter-sitemap.test.mjs apps/site/scripts/flows-location.test.mjs",
  data: [
    Smithers.file("scripts/check-docs.test.mjs"),
    ...docsLintInputs,
    Smithers.file("scripts/site-routes.test.mjs"),
    Smithers.file("src/data/migration-paths.json"),
    Smithers.file("src/data/mintlify-paths.json"),
    Smithers.file("scripts/filter-sitemap.mjs"),
    Smithers.file("scripts/filter-sitemap.test.mjs"),
    Smithers.file("package.json"),
    Smithers.file("docs/reference/support-matrix.md"),
    Smithers.file("public/_headers"),
    Smithers.file("scripts/flows-location.test.mjs"),
    Smithers.file("src/components/HeroStage.astro"),
    Smithers.file("//packages/smithers/build/targets/docs/guides/review-isolation.md"),
    Smithers.file("scripts/docs-text.mjs"),
    Smithers.file("scripts/docs-text.test.mjs"),
    Smithers.file("scripts/inline-comment.test.mjs"),
    Smithers.file("scripts/sync-api-docs.mjs"),
    Smithers.file("scripts/generate-llms.mjs"),
    Smithers.file("src/content/docs/docs/reference/http-api.mdx"),
    Smithers.file("//packages/smithers/gateway/docs/guides/serve-beyond-loopback.md"),
    Smithers.file("//packages/smithers/flows/sync/src/SyncProtocol.ts"),
    Smithers.file("//packages/smithers/flows/kernel/src/HostServices.ts"),
    Smithers.file("//packages/smithers/agent/registry/src/Discovery.ts"),
    Smithers.file("//packages/smthrs-deprecation/docs/notice.md"),
    Smithers.file("//packages/smithers/migrate/src/flow/MigrateFlow.ts"),
    Smithers.file("//packages/smithers/migrate/src/Scan.ts"),
    Smithers.file("//packages/smithers/flows/flow/src/DurableClock.ts"),
    Smithers.file("scripts/check-built-site.mjs"),
    Smithers.file("scripts/built-site.test.mjs"),
    Smithers.file("astro.config.mjs"),
    Smithers.file("//apps/sh/vite.config.ts"),
    Smithers.file("//apps/sh/open-source.html"),
    Smithers.file("//apps/mvp/src/router.tsx"),
    Smithers.file("//apps/mvp/src/features/bugs/contract.ts"),
    Smithers.file("public/robots.txt"),
    cliPackage.docsSources
  ]
})

/**
 * Every site suite runs in a target or a named workflow, every target declares
 * what its suites and scripts read, and an asset change invalidates the build.
 */
const buildInputsTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/build-inputs.test.mjs",
  data: [repoTargetsPackage.repositoryInputs]
})

/**
 * Three generators' `--check` run against a temporary copy of their inputs and
 * must exit 1 naming the stale file; no docs script may call process.exit().
 */
const checkExitTest = Smithers.Shell.Test({
  shell: "node --test --test-concurrency=1 apps/site/scripts/check-exit.test.mjs",
  data: [
    Smithers.file("scripts/check-exit.test.mjs"),
    ...[
      "check-docs",
      "docs-text",
      "gen-cli-data",
      "gen-cli-reference",
      "generate-llms",
      "generate-project-copy",
      "ingest-reference",
      "package-doc-links",
      "sync-api-docs",
      "sync-app-docs",
      "sync-support-docs"
    ].map((name) => Smithers.file(`scripts/${name}.mjs`)),
    Smithers.glob("src/content/docs/docs/**/*"),
    Smithers.glob("docs/app/diagrams/*"),
    Smithers.glob("src/data/**/*"),
    Smithers.glob("public/docs/**"),
    Smithers.file("public/llms.txt"),
    Smithers.file("public/llms-full.txt"),
    docsKit,
    Smithers.file("//packages/smithers/docs/guides/change-code.md"),
    // The copied tree carries every API page and the three ingested docs trees.
    ...packageApiPages,
    flowPackage.docsFiles,
    enginePackage.docsFiles,
    targetsPackage.docsFiles,
    Smithers.file("//packages/smithers/build/targets/docs/guides/review-credentials.md"),
    Smithers.file("//packages/smithers/build/targets/docs/guides/review-isolation.md")
  ]
})

/**
 * The generated project copy matches its source and retires superseded pages.
 */
const projectCopyTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/generate-project-copy.test.mjs",
  data: [
    Smithers.file("scripts/generate-project-copy.mjs"),
    Smithers.file("scripts/generate-project-copy.test.mjs"),
    Smithers.file("src/data/project.json"),
    Smithers.file("docs/installation.mdx"),
    Smithers.file("docs/app/pages/welcome.md"),
    Smithers.file("//README.md"),
    Smithers.file("//package.json")
  ]
})

/**
 * Installation and app docs commands resolve against the source CLI; planned
 * commands stay ticket-bound; the sidebar and published tree follow toc.ts.
 */
const installPageTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/install-page.test.mjs",
  data: [
    Smithers.file("scripts/install-page.test.mjs"),
    Smithers.file("scripts/sync-app-docs.mjs"),
    Smithers.file("scripts/gen-cli-reference.mjs"),
    Smithers.file("scripts/docs-text.mjs"),
    Smithers.file("src/data/docs-sidebar.json"),
    ...appDocsInputs,
    Smithers.file("src/layouts/Base.astro"),
    Smithers.glob("src/pages/**/*.astro"),
    Smithers.glob("docs/**/*"),
    Smithers.file("public/_redirects"),
    ...["T-INS-04", "T-INS-05", "T-INS-08"].map((name) => Smithers.file(`//.specs/engineering/tickets/${name}.md`)),
    Smithers.file("astro.config.mjs"),
    Smithers.file("src/data/project.json"),
    Smithers.glob("src/content/docs/docs/**/*"),
    cliPackage.docsSources,
    repoTargetsPackage.repositoryInputs
  ]
})

/** The app docs projection: toc.ts parsing, link and screenshot rewrites, the sidebar, and write, check and retirement. */
const appDocsTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/sync-app-docs.test.mjs",
  data: [
    Smithers.file("scripts/sync-app-docs.test.mjs"),
    Smithers.file("scripts/sync-app-docs.mjs"),
    Smithers.file("scripts/docs-text.mjs"),
    Smithers.file("docs/app/toc.ts")
  ]
})

/** The API reference and package guides name the exports, entry points and versions the source has. */
const apiReferenceTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/api-reference.test.mjs",
  data: [repoTargetsPackage.repositoryInputs]
})

/** Product pages, the migration guide and the agent index against the app, the CLI data and the repository home. */
const productDocsTest = Smithers.Shell.Test({
  shell:
    "node --test --test-concurrency=1 apps/site/scripts/flow-terms.test.mjs apps/site/scripts/llms-order.test.mjs apps/site/scripts/local-model-accuracy.test.mjs apps/site/scripts/migration-guide.test.mjs apps/site/scripts/product-copy.test.mjs apps/site/scripts/repository-install-link.test.mjs",
  data: [
    ...[
      "flow-terms",
      "llms-order",
      "local-model-accuracy",
      "migration-guide",
      "product-copy",
      "repository-install-link"
    ]
      .map((name) => Smithers.file(`scripts/${name}.test.mjs`)),
    Smithers.file("scripts/migration-guide.mjs"),
    ...siteRoutes,
    ...appDocsInputs,
    Smithers.file("public/_redirects"),
    Smithers.file("public/llms.txt"),
    Smithers.file("public/llms-full.txt"),
    Smithers.file("src/data/removed-commands.json"),
    Smithers.file("src/pages/migration/1.0.md"),
    Smithers.file("//.smithers/home.json"),
    mvpPackage.deploymentSources
  ]
})

/** The /demo form's script against the intake's own schema, and the retired /bug page. */
const intakeTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/demo-form.test.mjs apps/site/scripts/bug-redirect.test.mjs",
  data: [
    Smithers.file("scripts/demo-form.test.mjs"),
    Smithers.file("scripts/bug-redirect.test.mjs"),
    Smithers.file("src/pages/demo/index.astro"),
    Smithers.file("src/pages/bug.astro"),
    Smithers.file("//apps/bug-worker/src/demoRequestSchema.ts")
  ]
})

/** Preserve checkout state while recording against an owned detached worktree. */
const recordTapeTest = Smithers.Shell.Test({
  shell: "node --test apps/site/scripts/record-tape.test.mjs",
  data: [
    Smithers.file("scripts/record-tape.sh"),
    Smithers.file("scripts/record-tape.test.mjs"),
    Smithers.file("tapes/cli.tape"),
    Smithers.file("tapes/bin/smithers")
  ]
})

/**
 * Verify the package catalog's publication labels against the release roster:
 * a package the train does not publish cannot be presented as installable, and
 * one it does publish cannot be labelled workspace-private.
 */
const catalogPublicationTest = Smithers.Shell.Test({
  shell: "node --test --test-concurrency=1 apps/site/scripts/catalog-publication.test.mjs",
  data: [
    Smithers.file("scripts/catalog-publication.mjs"),
    Smithers.file("scripts/catalog-publication.test.mjs"),
    Smithers.file("docs/reference/api/index.mdx"),
    Smithers.glob("src/content/docs/docs/reference/api/*.mdx"),
    // The roster is checked against what every member manifest declares, so a
    // manifest flipping `private` has to re-run this.
    releaseRoster
  ]
})

/** The built pages carry their titles, descriptions, theme colors and previews. */
const pageMetadataTest = Smithers.NodeTest({
  runner: Smithers.testRunner([Smithers.file("//apps/site/scripts/page-metadata.test.mjs")]),
  srcs: [Smithers.file("//packages/smithers/ui/src/design/tokens.ts")]
}).provide(build)

/** The API index must link every published package; keep this in the docs verb. */
const docs = Smithers.DocsParity({
  cwd,
  readme: Smithers.file("README.md")
}).provide(catalogPublicationTest)

/**
 * The collector and resolver behind `//apps/site:smithersLinks`:
 * which smithers.sh URLs a published package ships, and whether the page a URL
 * lands on is about the URL's own path. Fixtures only, so it needs no site
 * build; the contract gate runs the same rules over the real build.
 *
 * @since 1.0.0
 * @category test
 */
const publishedLinksUnit = Smithers.NodeTest({
  runner: Smithers.testRunner([Smithers.file("//apps/site/scripts/published-links.test.mjs")]),
  srcs: [
    ...sources,
    Smithers.file("//apps/mvp/src/pwa.ts")
  ],
  cwd
}).provide(releaseRoster)

/** Verify the support claims against the release workflow and complete workspace inventory. */
const supportMatrixTest = Smithers.Shell.Test({
  shell: "node --test --test-concurrency=1 apps/site/scripts/support-matrix.test.mjs",
  data: [
    Smithers.file("scripts/support-matrix.test.mjs"),
    Smithers.file("//.smithers/flows/release/smoke-release.mjs"),
    Smithers.file("//packages/repo-targets/browser/browser-contract.mjs"),
    Smithers.file("//packages/repo-targets/contracts/fault-gaps.md"),
    Smithers.file("//CONTRIBUTING.md"),
    Smithers.file("//.smithers/flows/bench/README.md"),
    Smithers.file("src/data/removed-commands.json"),
    Smithers.file("src/data/versions.json"),
    Smithers.file("scripts/sync-support-docs.mjs"),
    Smithers.glob("docs/**/*"),
    Smithers.file("src/content/docs/docs/reference/api/index.mdx"),
    Smithers.file("src/content/docs/docs/installation.mdx"),
    Smithers.file("src/content/docs/changelogs/1.0.0-rc.0.mdx"),
    Smithers.file("//.github/workflows/ci.yml"),
    Smithers.file("//.github/workflows/release.yml"),
    Smithers.file("//.node-version"),
    Smithers.file("//.smithers/flows/release/pack-gates.mjs"),
    Smithers.file("//.smithers/flows/release/release-rehearsal.mjs"),
    releaseRoster,
    platformBunPackage.docsFiles,
    Smithers.file("//packages/smithers/flows/README.md")
  ]
})

/** Validate every stack under apps/ offline: the suite scans the directory and follows each stack's imports. */
const docsRuntimeTests = Smithers.Shell.Test({
  shell: "node --test --test-concurrency=1 apps/site/scripts/deployment.test.mjs",
  data: [repoTargetsPackage.repositoryInputs]
})

const docsLint = Smithers.Shell.Test({
  script: Smithers.file("scripts/check-docs.mjs"),
  data: docsLintInputs
})

/**
 * The docs redirect Worker's sources and what its tests read, beside the slug
 * roster and package list in `docsKit`. The map's freshness against the docs is
 * //.smithers/flows:packageDocs (`pnpm docs:check`).
 */
const docsRedirectSources = [
  Smithers.glob("docs-redirect/src/**/*.ts"),
  Smithers.file("infra/Alchemy.ts"),
  Smithers.file("infra/Deployment.ts"),
  Smithers.file("docs-redirect/scripts/workerd.mjs"),
  Smithers.file("docs-redirect/alchemy.run.ts"),
  Smithers.file("//packages/ci/scripts/site/fonts/Geist.woff2"),
  Smithers.file("//packages/ci/scripts/site/fonts/GeistMono.woff2"),
  Smithers.file("public/apple-touch-icon.png"),
  Smithers.file("//.smithers/flows/docs-sync/package-docs.d.mts"),
  // The agent page shows a change record in the agent package's own format.
  Smithers.file("//packages/smithers/agent/src/ChangeRecord.ts")
]

/**
 * Checks the docs redirect Worker against its own tsconfig.
 *
 * @since 1.0.0
 * @category build
 */
const docsRedirectCheck = Smithers.Typecheck({
  srcs: docsRedirectSources,
  tsconfig: Smithers.file("docs-redirect/tsconfig.json"),
  buildMode: false,
  incremental: false,
  cwd
}).provide(docsKit)

/**
 * The docs redirect Worker's suite under Bun: the decision and pass-through
 * cases, the config, and the bundle run in workerd.
 *
 * @since 1.0.0
 * @category test
 */
// Coverage policy: assertion-only for the Bun Worker suite. Bun's loaded-file
// coverage does not establish the whole production denominator; no percentage
// guarantee is claimed. See packages/repo-targets/contracts/README.md for the exception.
const docsRedirectTests = Smithers.NodeTest({
  runtime: Smithers.Runtime.Bun({ version: ">=1.4.0" }),
  runner: Smithers.testSuite(["docs-redirect/src"]),
  srcs: [...docsRedirectSources, Smithers.file("docs-redirect/tsconfig.json"), Smithers.file("//bunfig.toml")],
  cwd
}).provide(docsKit)

/**
 * Security review for the public site: the /demo intake form, the
 * Cloudflare _headers/_redirects, the docs redirect Worker, the recording
 * script that runs the CLI with provider credentials, and the install and
 * tutorial pages visitors copy into a shell.
 */
const securityReview = Smithers.SecurityReview({
  cwd,
  include: [
    "src/*.ts",
    "src/components/**",
    "src/layouts/**",
    "src/pages/**",
    "docs-redirect/src/**",
    "docs-redirect/alchemy.run.ts",
    "scripts/**",
    "tapes/**",
    "public/_headers",
    "public/_redirects",
    "astro.config.mjs",
    "docs/installation.mdx",
    "src/content/docs/docs/installation.mdx"
  ],
  checks: [
    {
      id: "demo-intake-form",
      title: "The demo form sends only the typed fields to the fixed intake endpoint",
      threat:
        "A visitor's name, work email and message reach a third party, or a script on the page rewrites where the form posts.",
      lookFor: [
        "An intake endpoint taken from a query parameter, env var, or page data instead of the literal bug.smithers.sh URL.",
        "The page shows success without a 201 receipt whose id matches the intake's ID format, or draws a new submissionId per retry.",
        "Error handling that renders the server's response body into the page with innerHTML.",
        "The fetch sending credentials or extra headers (cookies, tokens) to the cross-origin intake worker."
      ],
      paths: ["src/pages/demo/**", "scripts/demo-form.test.mjs"]
    },
    {
      id: "redirects",
      title: "Redirects stay on smithers.sh",
      threat:
        "An attacker uses a smithers.sh URL, or a retired `<slug>.smithers.sh` docs host, as an open redirect to a phishing origin.",
      lookFor: [
        "A _redirects rule whose destination is an absolute off-site URL or a splat that forwards a user-controlled host.",
        "A docs-redirect Location built from request text (host suffix, path, query or headers) instead of a value of the generated maps under https://github.com/smithersai/smithers/."
      ],
      paths: [
        "public/_headers",
        "public/_redirects",
        "scripts/check-built-site.mjs",
        "docs-redirect/src/**",
        "docs-redirect/alchemy.run.ts"
      ]
    },
    {
      id: "build-time-secret-exposure",
      title: "No secret or server-only env var is inlined into the built client bundle",
      threat:
        "Anyone who loads smithers.sh reads a provider key, deploy token, or dev API origin baked into static HTML or JS.",
      lookFor: [
        "import.meta.env reads of a non-PUBLIC_ variable in a component or client script.",
        "A vite `define` that embeds process.env values other than the commit sha.",
        "A fixture flag that stays active in a production build."
      ],
      paths: ["astro.config.mjs", "src/**"]
    },
    {
      id: "recording-scripts-credentials",
      title: "The recording script keeps provider credentials and git state on the operator's machine",
      threat:
        "Running record-tape leaks the operator's ChatGPT or API key into a committed recording, or removes a worktree it does not own.",
      lookFor: [
        "A tape or script that echoes env, prints auth files, or types a key that lands in public/media output.",
        "A cleanup trap that runs `rm -rf` or `git worktree remove` on a path not created by mktemp in the same script.",
        "An unquoted variable in a shell command that splits or globs a path with spaces."
      ],
      paths: ["scripts/record-tape.sh", "tapes/**"]
    },
    {
      id: "copyable-install-snippets",
      title: "Install and tutorial snippets that visitors run are safe to paste",
      threat:
        "A visitor who copies a docs command runs an unpinned remote script or leaks a key into shell history or a committed file.",
      lookFor: [
        "A `curl | sh` or `npx` command fetching from a host other than the project's own domains or npm.",
        "A snippet with a real-looking API key or token rather than a placeholder.",
        "A tutorial that writes a key into a source file instead of reading it from the environment."
      ],
      paths: ["docs/installation.mdx", "src/content/docs/docs/installation.mdx"]
    }
  ]
})

/**
 * Every smithers.sh URL a published package ships or prints lands on a built
 * page about the URL's own path: directly, or through one production redirect
 * that keeps every path segment, with the fragment present on the page.
 * `apps/site/scripts/published-links.mjs` holds the rules; its `--live` mode applies them
 * to production after a deploy.
 *
 * The route oracle is the emitted files under `apps/site/dist`, so the site's
 * build is a dependency rather than a step someone ran first. The edge orders
 * the build ahead of the gate, keys the gate on the build's own key so a
 * content change re-runs it, and puts the build's declared outputs in the
 * gate's sandbox read set.
 *
 * `dist` is deliberately not declared as an input: declared inputs expand at
 * plan time, and on a clean checkout the directory the build has not produced
 * yet expands to nothing, which is both a vacuous edge and no read at all.
 *
 * @since 1.0.0
 * @category test
 */
const smithersLinks = Smithers.NodeTest({
  runner: Smithers.testRunner([Smithers.file("//apps/site/scripts/smithers-links.test.mjs")]),
  srcs: [
    Smithers.file("//apps/site/scripts/published-links.mjs"),
    Smithers.file("//apps/site/scripts/site-routes.mjs"),
    Smithers.file("//apps/mvp/src/pwa.ts")
  ]
}).provide(build, releaseRoster)

const bench = Smithers.NodeBench({
  entry: Smithers.file("bench/run.mjs"),
  srcs: [Smithers.file("bench/run.mjs"), Smithers.file("scripts/docs-text.mjs")],
  cache: true,
  cwd
})

/** API reference Markdown pages checked by the patterns catalog link suite. */
const apiReferenceSources = Smithers.Filegroup({
  srcs: [Smithers.glob("src/content/docs/docs/reference/api/*.mdx")],
  cwd
})

/**
 * Build and documentation targets for the public site.
 *
 * @since 1.0.0
 * @category packages
 */
export const Package = Smithers.Package({
  targets: {
    apiReferenceSources,
    apiReferenceTest,
    bench,
    check,
    build,
    supportDocs,
    appDocs,
    appDocsTest,
    referenceIngest,
    cliData,
    cliReference,
    cliReferenceTest,
    cliDataTest,
    docsRegressionTest,
    publishedInstallTest,
    apiDocs,
    docsLint,
    docsTextTest,
    buildInputsTest,
    checkExitTest,
    projectCopyTest,
    installPageTest,
    productDocsTest,
    intakeTest,
    pageMetadataTest,
    recordTapeTest,
    supportMatrixTest,
    publishedLinksUnit,
    smithersLinks,
    catalogPublicationTest,
    docs,
    docsRuntimeTests,
    docsRedirectCheck,
    docsRedirectTests,
    llms,
    ...securityReview
  }
})
