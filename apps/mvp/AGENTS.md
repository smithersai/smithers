# apps/mvp

The browser workbench, plugins, PWA assets and frontend suites are maintained in
[smithersai/gui](https://github.com/smithersai/gui/tree/40bc4a2a0c9361d285c18bbe886de6c2bccd8a3b/web/workbench).
The host keeps its Worker, infrastructure, database and shared protocol source here.
App tests, lint, typechecking, benchmarks and Playwright restore the pinned GUI test
input at its original import paths. Run `node infra/gui-test-input.mjs` in this
directory before invoking those tools directly. The app scripts perform this step
automatically. For offline use, set `SMITHERS_GUI_SOURCE_ARCHIVE` to a codeload
archive matching `infra/gui-source.json`. Edit browser code in the GUI repository.
The production build uses the separately verified GUI asset bundle. Browser source paths
in the product guidance below refer to the GUI workbench.

The Smithers app, hosted only, built from scratch one feature at a time (Will, 2026-10-19; SCOPE-1, SCOPE-8). Work lands on `main` before Will reviews it, and he reviews every feature (HOST-3). [The rulings](docs/rulings.md) are the source of truth. It is the base every later feature builds on, so each feature lands with its architecture, tests, observability, benchmarks and docs, never "later".

## Everything is a plugin

Features are plugins on the one public plugin interface; the core holds only primitives ([decision 0017](docs/decisions/0017-everything-is-a-plugin.md), approved 2026-10-20; rulings PLUGIN-1). A new feature starts as a plugin, or its change says why the core needs it. Today's features in `src/features/` move onto the interface in the order 0017's [migration](docs/decisions/0017-everything-is-a-plugin.md#migration-of-current-features-in-order) gives.

## Use the Smithers SDK; extend it, never hand-roll

- When the app needs something a Smithers package should provide, add it to that package with tests and docs, then use it here. We maintain the SDK. A local copy in the app is tech debt.
- Examples: model calls and streaming (`@smthrs/model`); the configured model as a service (`HostModel` in `@smthrs/model-host`); UI components (`@smthrs/ui`).
- Read [docs/libraries.md](../../docs/libraries.md) before writing app code.
- Import packages from their root only.

## Durable flows

Every action, every model call included, is a durable Smithers flow step; see the root [AGENTS.md](../../AGENTS.md#everything-is-a-durable-flow-will-2026-10-19-permanent). The app writes no retry loops, background jobs or sweeps of its own.

## Effect

- Run an Effect only at the program's boundary. In the browser that is `start` (`src/boot.ts`), which `main.tsx` calls once. Elsewhere, bridge with the services captured there (`Effect.runPromiseWith`, `Effect.runSyncWith`) only where necessary: a DOM listener that must call `preventDefault` before it returns, a React event handler that dispatches an action, or a third-party callback that must return a Promise or a value. A listener whose events could be a `Stream` is a `Stream` (SDK-7, rule [`effect.boundary-only`](docs/rules.md#effectboundary-only)). On the backend, Alchemy's Effect-native Workers run the handlers, so the app never calls `runPromise`, `runFork` or `runSync` there.
- Use every library through Effect: a library's own Effect API when it has one (Effect `HttpClient`, `Config`, `@effect/sql-pg`), else an SDK wrapper: TanStack DB through `@smthrs/effect-tanstack-db`, Electric through `@smthrs/effect-electric`. App code calls the wrappers, never the raw library.
- Choices such as the model are services provided by layers, never constants in a handler.

## State (flux)

Read [docs/state.md](docs/state.md) first: the state machine is framework-free TypeScript that the web app, and later the TUI, adapt to.

- Route state lives in the URL, through TanStack Router (`src/router.tsx`). Never hand-roll routing.
- Shared state lives in Postgres. Electric syncs it into TanStack DB collections that the device keeps (SQLite on OPFS), and every write goes through a durable outbox to ChatApi (decision 0002). One tab's UI state lives in local-only TanStack DB collections. Components read through live queries and write through actions. See [docs/decisions/0001-electric-postgres-tanstack-db.md](docs/decisions/0001-electric-postgres-tanstack-db.md).
- No `useState`: even UI state, such as whether the composer is open or its draft, is a local-only collection.
- Every collection kept on the device and every outbox payload is declared in `src/device/registry.ts` (decision 0021). Changing a stored row's schema needs a new version, and for a local store or payload a migration; `src/device/schemas.test.ts` fails otherwise.
- No `useEffect` for data or state syncing.
- A feature's logic and its React views share its folder, never a file: no `.tsx` file imports `effect` or our Effect libraries, and no logic file imports `react` or `@tanstack/react-db`.

## Structure

- `src/screens/<screen>/`: one folder per route screen. It composes feature components; its stylesheet holds page layout only.
- `src/features/<feature>/`: one folder per feature, laid out as in [docs/state.md](docs/state.md).
- `worker/`: Cloudflare Workers, deployed and run locally by Alchemy (`alchemy.run.ts`). No Wrangler config.
  - `ChatApi.ts` is Effect-native: it stores questions in Postgres, proxies Electric shapes, serves the metered model endpoint (`POST /api/model/<role>`, [docs/features/model-endpoint.md](docs/features/model-endpoint.md)) and the answer routes the browser's agent answers through ([docs/features/agent.md](docs/features/agent.md)), keeps the conversation's views (`POST /api/views`, [docs/features/web-pages.md](docs/features/web-pages.md)) and renders the agent's generated views in its presentation realm (`worker/ViewRealm.ts`, [docs/features/views.md](docs/features/views.md)), keeps the agent's status and the person's answers to its questions (`/api/runs`, [docs/features/agent-status.md](docs/features/agent-status.md)), keeps each person's feed and what they follow (`/api/watches`, `/api/notifications/ack`, [docs/features/notifications.md](docs/features/notifications.md)), syncs model spend alerts to Admins (`/api/shapes/spend-alerts`, [docs/features/spend-alerts.md](docs/features/spend-alerts.md)), starts remote flows on the `FlowExecution` Durable Object ([docs/features/remote-flows.md](docs/features/remote-flows.md)), routes repositories to `RepoApi.ts` (cloning and reading at a commit, [docs/features/repo.md](docs/features/repo.md)), routes a repository's docs to `docs/Api.ts` ([docs/features/docs.md](docs/features/docs.md)), routes GitHub's webhook, git writes and the issues' shapes to `github/Api.ts` ([docs/features/issues.md](docs/features/issues.md)), routes changes to a repository's stack and the TODOs' shapes to `stack/Api.ts` ([docs/features/todos.md](docs/features/todos.md)), serves a TODO's run and a repository's to watch from the engine's schema and stops a repository's through `RemoteRuns.ts` ([docs/features/runs.md](docs/features/runs.md#a-run-on-cloudflare)), routes repository secrets' writes and names shape to `secrets/Api.ts` ([docs/features/secrets.md](docs/features/secrets.md)), and routes a repository's feeds, an outside collector's documents and its Maintainers' answers, to `feeds/Api.ts` ([docs/features/feeds.md](docs/features/feeds.md)). It never answers a question itself.
  - `SignIn.ts` is sign-in: the GitHub App's routes under `/api/auth/*` and the `Sessions` layer every route reads who is asking from ([docs/features/sign-in.md](docs/features/sign-in.md)).
  - `DevChatApi.ts` is ChatApi under `alchemy dev`, with real sign-in when the GitHub App is configured and a local developer signed in otherwise; a deploy never bundles it.
  - `index.ts` forwards `/api/*` and serves the app.
  - `Executions.ts` (the Alchemy Durable Object) and `ExecutionHost.ts` run remote flows, one Durable Object per execution; `flows/` holds those flows, which never import Cloudflare ([docs/features/remote-flows.md](docs/features/remote-flows.md)).
  - `branch/` holds the branch workspace's routes (tracking a branch, sharing it, its room, its terminals, its sandbox tools in `branch/SandboxCalls.ts`) and the one access policy they share (`branch/Access.ts`); `BranchSandboxes.ts` the branches' machines: one `SandboxObject` Durable Object and container per branch, the forge proxy its box clones through, and its tools, sleep and wake (`branch/Machine.ts`, [docs/features/sandbox-tools.md](docs/features/sandbox-tools.md)); `BranchRooms.ts` their rooms, one hibernating `RoomObject` per branch for presence ([docs/features/branch-workspace.md](docs/features/branch-workspace.md)).
  - `stack/` holds the stack's one writer (`Stack.ts`: the only code that writes a repository's TODOs, one transaction on its `stacks` row per change) and its route and shapes (`Api.ts`, `POST /api/repos/<owner>/<name>/stack`) ([docs/features/todos.md](docs/features/todos.md)).
  - `domains/` holds custom domains: the routes and shape (`Api.ts`), `domain/Verify` and `domain/Remove` (`DomainFlows.ts`), and the `DomainProvider` service with its Cloudflare for SaaS and DNS adapters, the only code that reaches a domain provider ([docs/features/domains.md](docs/features/domains.md)).
  - `personal/` holds a person's connections: routes and shape (`Api.ts`), `model/Put`, `model/Delete` and `model/CodexLink` (`ModelFlows.ts`), `PersonalModels`, which opens a person's model for one call (`Models.ts`), their subscriptions (`Subscriptions.ts`, `Codex.ts`, `Agents.ts`) and their ledger (`Usage.ts`) ([docs/features/personal-model.md](docs/features/personal-model.md)).
  - `runners/` holds external agents on runner machines: the runners' claim, heartbeat and settle routes (`Api.ts`), the agent job store `ExternalAgent` waits on (`Jobs.ts`), and an Admin's runners and agents (`Admin.ts`, `AdminFlows.ts`, `Store.ts`); `worker/flows/TodoSession.ts` runs a TODO on one ([docs/features/agent-runners.md](docs/features/agent-runners.md)); the fleet's projection and alert rules (`Fleet.ts`) and its shapes (`FleetApi.ts`), with `worker/flows/FleetAlert.ts` raising its alerts ([docs/features/fleet.md](docs/features/fleet.md)). A run's agent transcript is `RunContent` (`worker/RunContent.ts`), one Durable Object per run over the store in `runners/RunContent.ts`, fed by the runner events route and watched over a socket ([docs/features/agent-transcripts.md](docs/features/agent-transcripts.md)).
  - `secrets/` holds repository secrets: the write routes and names shape (`Api.ts`), `secret/Put` and `secret/Delete`, SECRETS_KEY's keys, and a branch box's egress (`SandboxEgress.ts`), over `@smthrs/secrets` ([docs/features/secrets.md](docs/features/secrets.md)).
- `db/`: the Postgres schema as Effect SQL migrations (`db/migrations`, `pnpm db:migrate`) and the client layer ChatApi, the migrations and the tests share. `docker-compose.yml` runs Postgres and Electric locally (`pnpm db:up`). Infrastructure: [docs/infrastructure.md](docs/infrastructure.md).
- Configurable values (model, API URL, keys) come from the environment through Effect `Config`, named for what they are, not for one vendor.
- Components, colors and the theme come from `@smthrs/ui` (`packages/smithers/ui`). A reusable piece the app needs goes into that library, with its test and docs, not into this app.
- `src/styles/fonts.css`: loads the Inter files the theme names.

## Tests, observability, performance

- **Unit (`pnpm test`):** every action, query, wrapper and handler, in Node. ChatApi's handlers run against the real compose Postgres; the model is the only scripted seam.
- **End to end (`pnpm e2e`):**
  - A feature works only if a real test passes against it: no route mocks or fake backends.
  - Cover multiple devices, offline use and reloads, because the app is local-first.
  - Every test fails on a 5xx from the app, a failed `/api/` request, a console error or a page error in any of its browsers. A test that causes one on purpose declares it with `expectServerError` or `expectConsoleError` from `e2e/watch.ts` ([docs/infrastructure.md](docs/infrastructure.md#server-and-console-errors)).
  - Each test records video and saves the browser's console on failure. `pnpm e2e:gifs` turns the last run's recordings into each flow's video (`~/Desktop/smithers-mvp/videos/<spec>/<test>.mp4`) and GIF preview, and fails on a GIF with blank, frozen or flashing frames (`pnpm e2e:gifs:check`). Each video opens on a 2 s title card: the feature (the describe blocks, else the spec's name), the test's name (its title up to the colon) and one line saying what it proves (a `summary` annotation, `test("title", { annotation: { type: "summary", description: "…" } }, …)`, else the title after the colon). Every page and device is a 1280×800 window recorded 1:1, never zoomed or cropped, and about half the tests run in dark mode, chosen per test by a hash of its spec and title (a test that needs a mode sets `{ type: "theme", description: "light" }`). Waits play fast, and a caption names each step in product words, never a URL or an id. `<test>.chapters.json` is `{ title, feature, name, line, status, theme, chapters }`: `status` is the run's (`passed`, `failed`, …), `theme` its mode and `chapters` the timeline from its `test.step`s and actions. Wrap a helper's user-visible action in `test.step` to name its chapter.
- **Observability:** every feature logs, traces and counts what it does, front end and back end, with tests and docs. Logs never carry message content or credentials.
- **Benchmarks (`pnpm bench`):** run locally and against a live deployment, compared with a baseline. A live run needs a session the bench doesn't carry yet ([docs/benchmarks.md](docs/benchmarks.md)).
- **Agent evals (`pnpm eval`):** the real agent against the real model through the metered endpoint, scored by checks, a zero-tolerance safety gate and the host's judge, and compared with a committed baseline ([docs/features/agent-evals.md](docs/features/agent-evals.md)). They spend tokens, so `pnpm test` runs only their unit tests.

## Runtime traps

- A read flow returns its data to the model beside any card it renders. A card-only read makes the agent invent the answer.
- WebKit (Safari, WKWebView, the Electrobun renderer) refuses a `Secure` cookie set over `http://127.0.0.1` or `http://localhost`. Chromium accepts it, so a Playwright tier passes while native sign-in fails.
- workerd throws on `fetch(…, { redirect: "error" })`; Bun accepts it, so local tests pass while every Worker read fails.
- Workers cancel a request that awaits I/O another request started. A module-scoped Effect `Cache`, `Deferred` or `Semaphore` shared across requests made 23 of 30 concurrent reads hang and 500; retries hide it.
- Hyperdrive drops the connection when a client closes a named prepared statement, which `@effect/sql-pg` does after 100 per connection; production migrations failed with `MigrationError`. A Postgres client behind Hyperdrive sets `prepare: false`.
- `ConfigProvider.fromEnv()` snapshots `process.env` on first read, so setting `DATABASE_URL` in a vitest file afterwards is ignored: an in-process import of `db/migrate.ts` migrated the dev database. Test CLIs in a subprocess with an explicit env, or pass a `ConfigProvider`.
- e2e "Couldn't answer" with an HTTP 429 is the dev server's `MODEL_DAILY_TOKEN_BUDGET`, not the provider. Killed runs stay charged until UTC midnight; raise the budget in `.env` and restart dev.
- Local e2e specs share the one home conversation, which answers one question at a time; a run left waiting blocks every later spec with `NotYourTurn`. Cookie-authenticated POSTs carry `x-smithers-device-person: @none`; scripted turn-taking specs run in the `local-turns` project with one worker.
- `alchemy dev` leaks `workerd` (parent pid 1) when its process group gets SIGKILL, because the RPC sidecar dies on EPIPE before its finalizers run. Stop dev servers by process group with SIGTERM first; 68 orphans filled swap and disk.
