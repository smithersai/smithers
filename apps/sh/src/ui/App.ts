import { Command, Head, Mount, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { HubClient } from "../client/HubClient.ts"
import { loadLocalSnapshot, saveLocalSnapshot } from "../client/LocalStore.ts"
import {
  Changeset,
  QuotaUsage,
  Sandbox,
  SessionInfo,
  User,
} from "../protocol/Schemas.ts"
import { renderLanding } from "./LandingView.ts"
import { AppRoute } from "./routes.ts"
import { TerminalMount, TerminalMountEvent } from "./TerminalMount.ts"

const AppModel = Schema.Struct({
  route: AppRoute,
  loading: Schema.Boolean,
  authenticated: Schema.Boolean,
  authMode: Schema.Literals(["github", "dev"]),
  user: Schema.NullOr(User),
  quota: Schema.NullOr(QuotaUsage),
  sandboxes: Schema.Array(Sandbox),
  activeSandboxId: Schema.NullOr(Schema.String),
  changesets: Schema.Array(Changeset),
  youAreDriver: Schema.Boolean,
  canDrive: Schema.Boolean,
  connected: Schema.Boolean,
  sidebarOpen: Schema.Boolean,
  changesetTitle: Schema.String,
  mcpSnippet: Schema.NullOr(Schema.String),
  driverCommandSeq: Schema.Number,
  driverCommand: Schema.NullOr(Schema.Literals(["claim_driver", "release_driver"])),
  error: Schema.NullOr(Schema.String),
})
export type AppModel = typeof AppModel.Type

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SessionLoaded: { info: SessionInfo },
  WorkspaceLoaded: {
    activeSandbox: Sandbox,
    sandboxes: Schema.Array(Sandbox),
    changesets: Schema.Array(Changeset),
    quota: QuotaUsage,
  },
  SandboxForked: {
    sandbox: Sandbox,
    quota: QuotaUsage,
  },
  SandboxStopped: {
    sandboxId: Schema.String,
    quota: QuotaUsage,
  },
  ChangesetCreated: {
    changeset: Changeset,
  },
  ChangesetMerged: {
    changeset: Changeset,
    mainSandbox: Sandbox,
  },
  McpTokenMinted: {
    snippet: Schema.String,
  },
  RequestFailed: {
    message: Schema.String,
  },
  ClickedToggleSidebar: {},
  ClickedSelectSandbox: { sandboxId: Schema.String },
  ClickedFork: {},
  ClickedStopSandbox: { sandboxId: Schema.String },
  ChangedChangesetTitle: { value: Schema.String },
  ClickedCreateChangeset: {},
  ClickedMergeChangeset: { changesetId: Schema.String },
  ClickedClaimDriver: {},
  ClickedReleaseDriver: {},
  ClickedMintMcp: {},
  ClickedDismissError: {},
  TerminalEvent: { event: TerminalMountEvent },
})
export type AppMessage = typeof AppMessage.Type

export class LoadSession extends Command.Service<LoadSession>()("sh/LoadSession", {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return () =>
        hub.session().pipe(
          Effect.match({
            onSuccess: (info) => AppMessage.SessionLoaded({ info }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export class OpenWorkspaceForRoute extends Command.Service<OpenWorkspaceForRoute>()(
  "sh/OpenWorkspaceForRoute",
  {
    args: { route: AppRoute },
    success: AppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return ({ route }) =>
        Effect.gen(function* () {
          if (route._tag === "Repo" || route._tag === "RepoSandbox") {
            const { org, repo } = route.params
            const activeSandbox =
              route._tag === "RepoSandbox"
                ? yield* hub.getSandbox(route.params.sandboxId)
                : (yield* hub.openSandbox({ kind: "repo", org, repo })).sandbox
            const [listed, changesets] = yield* Effect.all([
              hub.listSandboxes({ org, repo }),
              hub.listChangesets(org, repo),
            ])
            return AppMessage.WorkspaceLoaded({
              activeSandbox,
              sandboxes: [...listed.sandboxes],
              changesets: [...changesets],
              quota: listed.quota,
            })
          }

          const opened = yield* hub.openSandbox({ kind: "empty" })
          const listed = yield* hub.listSandboxes({ kind: "empty" })
          return AppMessage.WorkspaceLoaded({
            activeSandbox: opened.sandbox,
            sandboxes: [...listed.sandboxes],
            changesets: [],
            quota: listed.quota,
          })
        }).pipe(
          Effect.catch((err) => Effect.succeed(AppMessage.RequestFailed({ message: err.message }))),
        )
    }),
  )
}

export class ForkSandboxCmd extends Command.Service<ForkSandboxCmd>()("sh/ForkSandbox", {
  args: { sourceSandboxId: Schema.String },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return ({ sourceSandboxId }) =>
        hub.forkSandbox({ sourceSandboxId }).pipe(
          Effect.match({
            onSuccess: ({ sandbox, quota }) => AppMessage.SandboxForked({ sandbox, quota }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export class StopSandboxCmd extends Command.Service<StopSandboxCmd>()("sh/StopSandbox", {
  args: { sandboxId: Schema.String },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return ({ sandboxId }) =>
        hub.stopSandbox(sandboxId).pipe(
          Effect.match({
            onSuccess: ({ quota }) => AppMessage.SandboxStopped({ sandboxId, quota }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export class CreateChangesetCmd extends Command.Service<CreateChangesetCmd>()(
  "sh/CreateChangeset",
  {
    args: { sandboxId: Schema.String, title: Schema.String },
    success: AppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return ({ sandboxId, title }) =>
        hub.createChangeset({ sandboxId, title }).pipe(
          Effect.match({
            onSuccess: (changeset) => AppMessage.ChangesetCreated({ changeset }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export class MergeChangesetCmd extends Command.Service<MergeChangesetCmd>()(
  "sh/MergeChangeset",
  {
    args: { changesetId: Schema.String },
    success: AppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return ({ changesetId }) =>
        hub.mergeChangeset(changesetId).pipe(
          Effect.match({
            onSuccess: ({ changeset, mainSandbox }) =>
              AppMessage.ChangesetMerged({ changeset, mainSandbox }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export class MintMcpTokenCmd extends Command.Service<MintMcpTokenCmd>()("sh/MintMcpToken", {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* HubClient
      return () =>
        hub.mintToken().pipe(
          Effect.match({
            onSuccess: ({ mcpUrl, token, cliAttachExample }) =>
              AppMessage.McpTokenMinted({
                snippet: `MCP: ${mcpUrl}\nBearer: ${token}\nCLI: ${cliAttachExample}`,
              }),
            onFailure: (err) => AppMessage.RequestFailed({ message: err.message }),
          }),
        )
    }),
  )
}

export const AppCommandsLayer = Layer.mergeAll(
  LoadSession.layer,
  OpenWorkspaceForRoute.layer,
  ForkSandboxCmd.layer,
  StopSandboxCmd.layer,
  CreateChangesetCmd.layer,
  MergeChangesetCmd.layer,
  MintMcpTokenCmd.layer,
)

const isWorkspaceRoute = (route: AppRoute): boolean => route._tag !== "Landing"

const wsUrlForBrowser = (sandboxId: string): string => {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787"
  return `${origin.replace(/^https:/, "wss:").replace(/^http:/, "ws:")}/api/sandboxes/${encodeURIComponent(sandboxId)}/ws`
}

const activeSandboxOf = (model: AppModel): Sandbox | null =>
  model.sandboxes.find((s) => s.id === model.activeSandboxId) ?? model.sandboxes[0] ?? null

const routeLabelOf = (route: AppRoute): string =>
  AppRoute.match(route, {
    Landing: () => "Smithers",
    App: () => "smithers.sh",
    Repo: ({ params }) => `${params.org}/${params.repo}`,
    RepoSandbox: ({ params }) => `${params.org}/${params.repo}`,
  })

const persist = (model: AppModel) => {
  saveLocalSnapshot({
    sandboxes: model.sandboxes,
    changesets: model.changesets,
    lastSandboxId: model.activeSandboxId,
    sidebarOpen: model.sidebarOpen,
    updatedAt: Date.now(),
  })
}

export const App = Html.component({
  name: "SmithersShApp",
  props: Schema.Struct({ route: AppRoute }),
  model: AppModel,
  message: AppMessage,
}).make({
  init: ($) => {
    const cached = loadLocalSnapshot()
    return $.set({
      route: $.props.route,
      loading: true,
      authenticated: false,
      authMode: "github",
      user: null,
      quota: null,
      sandboxes: [...cached.sandboxes],
      activeSandboxId: cached.lastSandboxId,
      changesets: [...cached.changesets],
      youAreDriver: false,
      canDrive: false,
      connected: false,
      sidebarOpen: cached.sidebarOpen,
      changesetTitle: "",
      mcpSnippet: null,
      driverCommandSeq: 0,
      driverCommand: null,
      error: null,
    }).run(LoadSession.make())
  },

  update: {
    ChangedRoute: ($, { route }) =>
      $.model.authenticated && isWorkspaceRoute(route)
        ? $.evolve({ route, error: null }).run(OpenWorkspaceForRoute.make({ route }))
        : $.evolve({ route, error: null }),

    SessionLoaded: ($, { info }) => {
      const step = $.evolve({
        loading: false,
        authenticated: info.authenticated,
        authMode: info.authMode,
        user: info.user,
        quota: info.quota,
      })
      return info.authenticated && isWorkspaceRoute($.model.route)
        ? step.run(OpenWorkspaceForRoute.make({ route: $.model.route }))
        : step
    },

    WorkspaceLoaded: ($, { activeSandbox, sandboxes, changesets, quota }) => {
      const merged = sandboxes.some((s) => s.id === activeSandbox.id)
        ? sandboxes
        : [activeSandbox, ...sandboxes]
      persist({
        ...$.model,
        loading: false,
        sandboxes: merged,
        activeSandboxId: activeSandbox.id,
        changesets,
        quota,
        error: null,
      })
      return $.evolve({
        loading: false,
        sandboxes: merged,
        activeSandboxId: activeSandbox.id,
        changesets,
        quota,
        error: null,
      })
    },

    SandboxForked: ($, { sandbox, quota }) => {
      const nextSandboxes = [...$.model.sandboxes, sandbox]
      persist({
        ...$.model,
        sandboxes: nextSandboxes,
        activeSandboxId: sandbox.id,
        quota,
        error: null,
      })
      return $.evolve({
        sandboxes: nextSandboxes,
        activeSandboxId: sandbox.id,
        quota,
        error: null,
      })
    },

    SandboxStopped: ($, { sandboxId, quota }) => {
      const nextSandboxes = $.model.sandboxes.filter((s) => s.id !== sandboxId)
      const nextActive =
        $.model.activeSandboxId === sandboxId
          ? (nextSandboxes[0]?.id ?? null)
          : $.model.activeSandboxId
      return $.evolve({
        sandboxes: nextSandboxes,
        activeSandboxId: nextActive,
        quota,
      })
    },

    ChangesetCreated: ($, { changeset }) =>
      $.evolve({
        changesets: [...$.model.changesets, changeset],
        changesetTitle: "",
        error: null,
      }),

    ChangesetMerged: ($, { changeset, mainSandbox }) =>
      $.evolve({
        changesets: $.model.changesets.map((c) =>
          c.id === changeset.id
            ? changeset
            : c.parentChangesetId === changeset.id && c.status === "open"
              ? { ...c, baseBranch: mainSandbox.branch }
              : c,
        ),
        sandboxes: $.model.sandboxes.map((s) => (s.id === mainSandbox.id ? mainSandbox : s)),
        error: null,
      }),

    McpTokenMinted: ($, { snippet }) => $.evolve({ mcpSnippet: snippet }),

    RequestFailed: ($, { message }) => $.evolve({ loading: false, error: message }),

    ClickedToggleSidebar: ($) => {
      const sidebarOpen = !$.model.sidebarOpen
      persist({ ...$.model, sidebarOpen })
      return $.evolve({ sidebarOpen })
    },

    ClickedSelectSandbox: ($, { sandboxId }) =>
      $.evolve({ activeSandboxId: sandboxId, error: null }),

    ClickedFork: ($) => {
      const active = activeSandboxOf($.model)
      return active ? $.run(ForkSandboxCmd.make({ sourceSandboxId: active.id })) : $.model
    },

    ClickedStopSandbox: ($, { sandboxId }) => $.run(StopSandboxCmd.make({ sandboxId })),

    ChangedChangesetTitle: ($, { value }) => $.evolve({ changesetTitle: value }),

    ClickedCreateChangeset: ($) => {
      const active = activeSandboxOf($.model)
      if (!active || active.isMain || !active.repo) return $.model
      const title = $.model.changesetTitle.trim() || active.branch
      return $.run(CreateChangesetCmd.make({ sandboxId: active.id, title }))
    },

    ClickedMergeChangeset: ($, { changesetId }) => $.run(MergeChangesetCmd.make({ changesetId })),

    ClickedClaimDriver: ($) =>
      $.evolve({
        driverCommandSeq: $.model.driverCommandSeq + 1,
        driverCommand: "claim_driver",
      }),

    ClickedReleaseDriver: ($) =>
      $.evolve({
        driverCommandSeq: $.model.driverCommandSeq + 1,
        driverCommand: "release_driver",
      }),

    ClickedMintMcp: ($) => $.run(MintMcpTokenCmd.make()),

    ClickedDismissError: ($) => $.evolve({ error: null }),

    TerminalEvent: ($, { event }) =>
      TerminalMountEvent.match(event, {
        Connected: () => $.evolve({ connected: true }),
        Disconnected: () => $.evolve({ connected: false }),
        LeaseUpdated: ({ lease, youAreDriver, canDrive }) =>
          $.evolve({
            youAreDriver,
            canDrive,
            sandboxes: $.model.sandboxes.map((s) =>
              s.id === $.model.activeSandboxId ? { ...s, lease } : s,
            ),
          }),
        CommitObserved: ({ sandboxId, commit }) =>
          $.evolve({
            sandboxes: $.model.sandboxes.map((s) =>
              s.id === sandboxId
                ? { ...s, headCommit: commit, commits: [...s.commits, commit] }
                : s,
            ),
          }),
        TerminalError: ({ message }) => $.evolve({ error: message }),
      }),
  },

  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
  ],

  head: ({ model }) => {
    if (model.route._tag === "Landing") return [Head.title("Smithers")]
    const active = activeSandboxOf(model)
    const suffix = active ? ` · ${active.branch}` : ""
    return [Head.title(`${routeLabelOf(model.route)}${suffix}`)]
  },

  view: (h, model) => {
    if (model.route._tag === "Landing") {
      return renderLanding(h, {
        authenticated: model.authenticated,
        authMode: model.authMode,
      })
    }

    if (model.loading) {
      return h.div.class("sh-auth-gate").children(h.h1("smithers.sh"), h.p("Loading..."))
    }

    if (!model.authenticated) {
      const returnTo = typeof window !== "undefined" ? window.location.pathname : "/app"
      const primarySignIn =
        model.authMode === "github"
          ? `/api/auth/sign-in?return=${encodeURIComponent(returnTo)}`
          : `/auth/github?returnTo=${encodeURIComponent(returnTo)}`
      return h.div.class("sh-auth-gate").children(
        h.h1("smithers.sh"),
        model.error
          ? h.div.class("sh-error-banner").children(
              h.span(`Session check failed: ${model.error}`),
              h.a.class("sh-btn").attr("href", returnTo).attr("target", "_self").children("Retry"),
            )
          : null,
        h.p(
          model.route._tag === "Repo" || model.route._tag === "RepoSandbox"
            ? `Sign in with GitHub to open ${routeLabelOf(model.route)}`
            : "Sign in with GitHub to open a terminal sandbox.",
        ),
        h.div.class("sh-row").children(
          h.a
            .class("sh-btn primary")
            .attr("href", primarySignIn)
            .attr("target", "_self")
            .children(model.authMode === "github" ? "Sign in with GitHub" : "Sign in (Maintainer)"),
          model.authMode === "dev"
            ? h.a
                .class("sh-btn")
                .attr(
                  "href",
                  `/auth/github?login=guest&role=user&returnTo=${encodeURIComponent(returnTo)}`,
                )
                .attr("target", "_self")
                .children("Sign in (Non-maintainer)")
            : null,
        ),
      )
    }

    const active = activeSandboxOf(model)
    const isMaintainer = model.user?.role === "maintainer"
    const isRepoView = active?.repo !== null && active?.repo !== undefined
    const driverLabel = active?.lease.driver?.label ?? null

    return h.div.class("sh-shell").children(
      h.aside.class(model.sidebarOpen ? "sh-sidebar" : "sh-sidebar collapsed").children(
        h.div.class("sh-header").children(
          model.sidebarOpen
            ? h.a.class("sh-brand").attr("href", "/").children(routeLabelOf(model.route))
            : null,
          h.button
            .class("sh-btn")
            .attr("title", model.sidebarOpen ? "Collapse sidebar" : "Expand sidebar")
            .on("click", AppMessage.ClickedToggleSidebar())
            .children(model.sidebarOpen ? "⟨" : "⟩"),
        ),

        model.sidebarOpen
          ? h.div.class("sh-section").children(
              h.div.class("sh-section-title").children(
                h.span("Control"),
                h.span(model.connected ? "live" : "connecting"),
              ),
              h.div.class("sh-row").children(
                h.span
                  .class(model.youAreDriver ? "sh-pill driving" : "sh-pill viewing")
                  .children(
                    model.youAreDriver
                      ? "● Driving"
                      : driverLabel
                        ? `○ Viewing (${driverLabel})`
                        : "○ Viewing",
                  ),
                model.youAreDriver
                  ? h.button
                      .class("sh-btn")
                      .on("click", AppMessage.ClickedReleaseDriver())
                      .children("Release")
                  : model.canDrive
                    ? h.button
                        .class("sh-btn")
                        .on("click", AppMessage.ClickedClaimDriver())
                        .children("Drive")
                    : null,
              ),
              active && !model.canDrive && active.isMain
                ? h.div.class("sh-muted").children("main is maintainer-only — fork to edit")
                : null,
            )
          : null,

        model.sidebarOpen
          ? h.div.class("sh-section").children(
              h.div.class("sh-section-title").children(
                h.span("Sandboxes"),
                h.button
                  .class("sh-btn")
                  .attr("disabled", active === null ? "" : undefined)
                  .on("click", AppMessage.ClickedFork())
                  .children("Fork"),
              ),
              h.ul.class("sh-list").children(
                model.sandboxes.map((sb) =>
                  h.li.key(sb.id).children(
                    h.div.class("sh-row").children(
                      h.button
                        .class(sb.id === active?.id ? "sh-item active" : "sh-item")
                        .on("click", AppMessage.ClickedSelectSandbox({ sandboxId: sb.id }))
                        .children(
                          h.span(sb.isMain ? `${sb.branch} ★` : sb.branch),
                          h.span.class("sh-muted").children(
                            sb.commits.length > 0 ? `${sb.commits.length}c` : "",
                          ),
                        ),
                      !sb.isMain && (sb.ownerId === model.user?.id || isMaintainer)
                        ? h.button
                            .class("sh-btn")
                            .attr("title", "Stop sandbox")
                            .on("click", AppMessage.ClickedStopSandbox({ sandboxId: sb.id }))
                            .children("×")
                        : null,
                    ),
                  ),
                ),
              ),
            )
          : null,

        model.sidebarOpen && isRepoView
          ? h.div.class("sh-section").children(
              h.div.class("sh-section-title").children(h.span("Changesets")),
              active && !active.isMain
                ? h.div.class("sh-row").children(
                    h.input
                      .class("sh-input")
                      .attr("placeholder", "Changeset title...")
                      .value(model.changesetTitle)
                      .on("input", ({ value }) => AppMessage.ChangedChangesetTitle({ value })),
                    h.button
                      .class("sh-btn")
                      .on("click", AppMessage.ClickedCreateChangeset())
                      .children("+"),
                  )
                : null,
              model.changesets.length === 0
                ? h.div.class("sh-muted").children("No stacked changesets")
                : h.div.class("sh-list").children(
                    model.changesets.map((cs) =>
                      h.div
                        .key(cs.id)
                        .class("sh-cs-card")
                        .attr("style", `margin-left: ${Math.min(cs.stackIndex * 10, 30)}px`)
                        .children(
                          h.div.class("sh-row").children(
                            h.span(cs.title),
                            h.span.class("sh-muted").children(cs.status),
                          ),
                          h.div.class("sh-muted").children(
                            `${cs.branch} → ${cs.baseBranch} · ${cs.commits.length} commits`,
                          ),
                          cs.status === "open" && isMaintainer
                            ? h.button
                                .class("sh-btn primary")
                                .on(
                                  "click",
                                  AppMessage.ClickedMergeChangeset({ changesetId: cs.id }),
                                )
                                .children("Merge to main")
                            : null,
                        ),
                    ),
                  ),
            )
          : null,

        model.sidebarOpen
          ? h.div.class("sh-footer").children(
              model.user
                ? h.div.class("sh-row").children(
                    h.span.class("sh-muted").children(`@${model.user.login}`),
                    h.span.class("sh-pill").children(
                      model.quota?.unlimited
                        ? "maintainer"
                        : `${model.quota?.activeSandboxes ?? 0}/${model.quota?.maxSandboxes ?? 2} boxes`,
                    ),
                  )
                : null,
              h.div.class("sh-row").children(
                h.button
                  .class("sh-btn")
                  .on("click", AppMessage.ClickedMintMcp())
                  .children("MCP / CLI"),
                h.a
                  .class("sh-btn")
                  .attr("href", "/auth/logout")
                  .attr("target", "_self")
                  .children("Sign out"),
              ),
              model.mcpSnippet
                ? h.pre.class("sh-mcp-box").children(model.mcpSnippet)
                : null,
            )
          : null,
      ),

      h.main.class("sh-terminal-area").children(
        model.error
          ? h.div.class("sh-error-banner").children(
              h.span(model.error),
              h.button
                .class("sh-btn")
                .on("click", AppMessage.ClickedDismissError())
                .children("×"),
            )
          : null,
        active
          ? h.div
              .class("sh-terminal-host")
              .onMount(
                Mount.map(
                  TerminalMount({
                    sandboxId: active.id,
                    wsUrl: wsUrlForBrowser(active.id),
                    readOnly: !model.youAreDriver,
                    driverCommandSeq: model.driverCommandSeq,
                    driverCommand: model.driverCommand,
                  }),
                  (event) => AppMessage.TerminalEvent({ event }),
                ),
              )
          : h.div.class("sh-auth-gate").children(h.p("Starting sandbox...")),
      ),
    )
  },
})
