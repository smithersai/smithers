# Smithers Factory

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Build software from editable prompts.</strong></p>

<p align="center">
  <a href="https://factory.smithers.sh/">Factory</a> ·
  <a href="../site/docs/app/pages/factory.md">Guide</a> ·
  <a href="https://github.com/smithersai/apron-client-factory">Apron Relay</a> ·
  <a href="repository-replay.md">Smithers repo</a> ·
  <a href="workspace.md">Workspace tools</a> ·
  <a href="#routing">Routing</a>
</p>

## Overview

Smithers Factory saves the files each prompt produces. When you change an inbox rule, you can see which files need new code and which you can keep. The diagram compares
[recorded Apron authoring runs](https://github.com/smithersai/apron-client-factory/blob/c5ea0859e6a79747bf8cd3bc4fbcc0657829b8d1/factory/authoring.json).
Selecting a change reads the bundled comparison. Only the local terminal example
builds an app, using the verified Swift records available today.

## Quickstart

Open [TEVM](https://factory.smithers.sh/tevm) or [Smithers](https://factory.smithers.sh/smithers). **Code** opens the factory’s Git tree at the recorded revision. Press **t** to find a file. Prompts, product definitions and selected source documents open in the page. Files marked ↗ open on GitHub. **Mythical history** explains the recipe and **Outputs** shows the generated files.

In **Compare**, select an integration file and switch between its diff and the two recorded versions. **Check hashes** compares all 26 embedded outputs to the hashes in the same recording. Reproduce locally for independent verification. **Factory** offers the generated sources for either profile as a tar archive. The archives include a license and omit dependencies, build tools and local state. **Run locally** shows how to execute the pinned public example. Choose **Edit & rebuild** for a personal branch. The browser runs trusted, precompiled clients. The downloadable runner regenerates the files, runs their tests and shares local review state with CLI and MCP clients.

[Try a correction and run a workspace](workspace.md) · [Try a rule change and connect an agent](../mvp/docs/features/executable-factory.md#make-a-change-from-code) · [Discover workflows](discovery.md) · [Continue another branch](continuation.md) · [Verify a public refresh](refresh.md)

For the existing [Apron walkthrough](https://factory.smithers.sh/#main), select **Inbox order**. The saved run rewrote the inbox and the file that connects it to the app. It reused the other five files byte for byte.

Select a step to see its direct inputs and its output. The source link points
to the matching ApronFactory.vibe revision. The opening copy button shares
the same skill instructions as the starter section.

## Refresh the public recordings

In a clean, trusted checkout of [tevm-factory](https://github.com/evmts/tevm-factory) or [smithers-factory](https://github.com/smithersai/smithers-factory), follow that repository’s README and run `node tools/explorer.mjs`. Replay once more in a fresh workspace and compare the two exports. Review all embedded text for public distribution. Copy the resulting file to `recordings/<product>.json`, include its license and update the exact revision in `explorer.mjs`. Keep both profiles from the same revision. The build rejects a broken hash or missing check. The two recordings cover working examples, with the larger architecture profiles left to their respective repositories.

Refresh the matching Git tree from the same reviewed full clone. From `apps/factory-site`, run `node snapshot.mjs tevm /path/to/tevm-factory` or `node snapshot.mjs smithers /path/to/smithers-factory`. Review the generated `recordings/*-tree.json` before publishing. The generator reads committed objects at the configured revision. It never copies working tree edits.

The explorer uses the local review app’s mark, illustrations and stylesheet in an isolated shadow root. The explorer and Apron walkthrough share the Paper theme, including a reader’s manual choice. Orange tracks regenerated files on the punched cards. Yellow identifies the main action. The original #tevm and #smithers links still open Code. Tabs and paths are shareable fragments. With scripts disabled the Apron walkthrough and documentation remain available.

## Build the site

Each punched card in `plates.mjs` represents one recorded file. The run data
in `build.mjs` drives the highlighting and the text equivalent. The static page
shares the Effect UI renderer, copy helper and Geist type with other Smithers sites.
The reading face is Newsreader from `@fontsource-variable/newsreader` 5.3.1
(Latin, optical size and weight). Both OFL licenses ship in the HTML.

From a clean checkout with workspace
dependencies, Node 24, Bun 1.4 and Playwright Chromium installed, run

```sh
node apps/factory-site/build.mjs
node --test apps/factory-site/site.test.mjs packages/ci/scripts/splash.browser.mjs apps/site/scripts/deployment.test.mjs
python3 -m http.server 5149 --bind 127.0.0.1 --directory apps/factory-site/dist
```

Set `CHROMIUM_EXECUTABLE_PATH` to use an existing browser. The static page embeds
all required assets so the illustration, comparison and guide work without scripts.

The `#docs` view builds from [the Factory guide](../site/docs/app/pages/factory.md).
Edit that Markdown once and run `pnpm docs:sync` for the main docs site. The
Factory build renders it with Bun at build time and embeds the diagram inline.

## Routing

The app owns the domain and its dashboard. This separate static Worker receives
only the exact paths `/`, `/tevm`, `/smithers`, `/tevm/`, `/smithers/` and `/sw.js` on `factory.<zone>`. Share the clean URLs without query strings. Leave `FACTORY_SITE_ZONE` unset to plan
without a route. Set it to the parent zone to serve the page. Never use a wildcard
or claim the custom domain. The Worker has no workers.dev endpoint.

The dashboard registers a service worker scoped to the whole origin. On this shared hostname, `/index.html` redirects to the Factory home page. The dashboard’s usual single-page navigation fallback could therefore serve an old Factory homepage even at a new repository URL. This host serves a small replacement worker at the original script URL. It passes requests through to the network, leaves existing storage intact and refreshes open Factory pages on activation. The dashboard on this alias requires a network connection. Other origins keep their own workers.

The replacement does not navigate dashboard tabs. A running dashboard can handle a controller change itself. If a tab already shows the cached homepage under a dashboard URL, reload after the service worker updates. If a redirect lost the original path, open the direct project link. Confirm that `/sw.js` returns JavaScript and `Cache-Control: public, max-age=0, must-revalidate` after deployment.

Use an authenticated Alchemy profile and the same shared state and stage for every
rollout. Review any pre-existing Worker and its routes before adopting it. Only
the static Worker should change. Verify the root, both repositories and the dashboard independently.

```sh
cd apps/factory-site
../bug-worker/node_modules/.bin/alchemy deploy --dry-run --stage "${ALCHEMY_STAGE:?set ALCHEMY_STAGE}"
../bug-worker/node_modules/.bin/alchemy deploy --stage "${ALCHEMY_STAGE:?set ALCHEMY_STAGE}"
```
