import { preloadKind } from "./pwa"
import { ROUTE_PATHS } from "./routePaths"
import { openBranchPage } from "./features/branch/navigation"
import { createRootRouteWithContext, createRoute, createRouter, lazyRouteComponent as lazyTanStackComponent, notFound, redirect, type AnyRouter, type RouterHistory } from "@tanstack/react-router"
import type { BranchView } from "./features/branch/branch.vibe"
import type { DomainsView } from "./features/domains/domains.vibe"
import type { FlowsUiView } from "./features/flows-ui/flowsUi.vibe"
import { pathOfSplat } from "./features/docs/contract"
import type { DocsView } from "./features/docs/docs.vibe"
import type { HomeView } from "./features/home/home.vibe"
import { issueNumberOf } from "./features/issues/contract"
import type { IssuesLayer } from "./features/issues/issues.vibe"
import { PULL_TABS, type PullTab } from "./features/pulls/contract"
import type { PullsLayer } from "./features/pulls/pulls.vibe"
import { type StackFilter, stackFilterOf, todoNumberOf } from "./features/todos/contract"
import type { TodosView } from "./features/todos/todos.vibe"
import { canonicalRepoHref, lineSearch, staysInRepository } from "./features/repo/paths"
import type { RepoView } from "./features/repo/repo.vibe"
import type { RunsView } from "./features/runs/runs.vibe"
import type { SecretsLayer } from "./features/secrets/secrets.vibe"
import type { McpView } from "./features/mcp/store.vibe"
import type { WorkbenchView } from "./features/workbench/store.vibe"
import type { BillingView } from "./features/billing/store.vibe"
import type { ForkView } from "./features/fork/store.vibe"
import { isProfileOwner } from "./features/profile/contract"
import type { ProfileView } from "./features/profile/profile.vibe"
import { canonicalProfileHref, profileSearch } from "./features/profile/view"
import type { TerminalView } from "./features/terminal/terminal.vibe"
import type { ViewsView } from "./features/views/views.vibe"
import { BranchPendingScreen } from "./screens/branch/BranchPendingScreen"
import { FlowPendingScreen } from "./screens/flows/FlowPendingScreen"
import { listSearch } from "./features/issues/list"
import { commitmentSearch } from "./features/issues/lifecycle"
import { workSearch } from "./features/issues/workView"
import { IssuesPendingScreen } from "./screens/issues/IssuesPendingScreen"
import { IssuePendingScreen } from "./screens/issues/IssuePendingScreen"
import { repoGated } from "./features/repo/components/RepoGate"
import { Root } from "./screens/root/Root"
import { RouteNotFound } from "./screens/root/RouteNotFound"
import { RouteError } from "./screens/root/RouteError"
import { runOriginSearch, runsSearch } from "./features/runs/page"
import type { PluginsView } from "./plugins/ui.vibe"

// TanStack automatically reloads synchronously for an unwrapped browser import failure. Smithers owns release
// recovery so an unavailable route cannot discard an editor or an in-memory draft before the new worker activates.
function lazyRouteComponent<T extends Record<string, unknown>, K extends keyof T>(load: () => Promise<T>, name: K) {
  return lazyTanStackComponent(async () => {
    try { return await load() }
    catch (error) {
      const kind = preloadKind(error)
      if (kind === "module" || kind === "stylesheet") {
        const unavailable = new Error("Route module unavailable")
        unavailable.name = "RouteModuleUnavailable"
        throw unavailable
      }
      throw error
    }
  }, name)
}

// Route-level code splitting: every screen loads lazily in its own chunk and preloads on link hover/focus
// (`defaultPreload: "intent"`), keeping heavy editors, diffs, syntax highlighters, terminal and chat off the entry path.
const AppScreen = lazyRouteComponent(() => import("./screens/app/AppScreen"), "AppScreen")
const TreeScreen = lazyRouteComponent(() => import("./screens/branch/BranchScreen"), "TreeScreen")
const BlobScreen = lazyRouteComponent(() => import("./screens/branch/BranchScreen"), "BlobScreen")
const CodeScreen = lazyRouteComponent(() => import("./screens/flows/CodeScreen"), "CodeScreen")
const DraftScreen = lazyRouteComponent(() => import("./screens/flows/DraftScreen"), "DraftScreen")
const FlowsScreen = lazyRouteComponent(() => import("./screens/flows/FlowsScreen"), "FlowsScreen")
const NewFlowScreen = lazyRouteComponent(() => import("./screens/flows/NewFlowScreen"), "NewFlowScreen")
const IssueScreen = lazyRouteComponent(() => import("./screens/issues/IssueScreen"), "IssueScreen")
const IssuesScreen = lazyRouteComponent(() => import("./screens/issues/IssuesScreen"), "IssuesScreen")
const NewIssueScreen = lazyRouteComponent(() => import("./screens/issues/NewIssueScreen"), "NewIssueScreen")
const PullScreen = lazyRouteComponent(() => import("./screens/pulls/PullScreen"), "PullScreen")
const PullsScreen = lazyRouteComponent(() => import("./screens/pulls/PullsScreen"), "PullsScreen")
const StackScreen = lazyRouteComponent(() => import("./screens/stack/StackScreen"), "StackScreen")
const TodoScreen = lazyRouteComponent(() => import("./screens/stack/TodoScreen"), "TodoScreen")
const ActionRunScreen = lazyRouteComponent(() => import("./screens/actions/ActionRunScreen"), "ActionRunScreen")
const ActionsScreen = lazyRouteComponent(() => import("./screens/actions/ActionsScreen"), "ActionsScreen")
const Landing = lazyRouteComponent(() => import("./screens/landing/Landing"), "Landing")
const DocsScreen = lazyRouteComponent(() => import("./screens/docs/DocsScreen"), "DocsScreen")
const RepoHomeScreen = lazyRouteComponent(() => import("./screens/repo/RepoHomeScreen"), "RepoHomeScreen")
const BranchesScreen = lazyRouteComponent(() => import("./screens/repo/BranchesScreen"), "BranchesScreen")
const RepoScreen = lazyRouteComponent(() => import("./screens/repo/RepoScreen"), "RepoScreen")
const RunScreen = lazyRouteComponent(() => import("./screens/runs/RunScreen"), "RunScreen")
const ConversationsScreen = lazyRouteComponent(() => import("./screens/conversations/ConversationsScreen"), "ConversationsScreen")
const RunsScreen = lazyRouteComponent(() => import("./screens/runs/RunsScreen"), "RunsScreen")
const SecretsScreen = lazyRouteComponent(() => import("./screens/secrets/SecretsScreen"), "SecretsScreen")
const RepoSettingsScreen = lazyRouteComponent(() => import("./screens/repo-settings/RepoSettingsScreen"), "RepoSettingsScreen")
const SettingsScreen = lazyRouteComponent(() => import("./screens/settings/SettingsScreen"), "SettingsScreen")
const McpAuthorizeScreen = lazyRouteComponent(() => import("./screens/mcp/McpAuthorizeScreen"), "McpAuthorizeScreen")
const WaitlistScreen = lazyRouteComponent(() => import("./screens/waitlist/WaitlistScreen"), "WaitlistScreen")
const WorkbenchScreen = lazyRouteComponent(() => import("./screens/workbench/WorkbenchScreen"), "WorkbenchScreen")
const ProfileScreen = lazyRouteComponent(() => import("./screens/profile/ProfileScreen"), "ProfileScreen")
const PluginScreen = lazyRouteComponent(() => import("./screens/plugin/PluginScreen"), "PluginScreen")
const RepoPluginScreen = lazyRouteComponent(() => import("./screens/plugin/RepoPluginScreen"), "RepoPluginScreen")
const ViewScreen = lazyRouteComponent(() => import("./screens/view/ViewScreen"), "ViewScreen")

// The app's routes. A repository's are GitHub's paths (decision 0006 §2): swapping github.com for the app's domain
// opens the same view. Each route opens what it shows through the layers main.tsx hands the router, so nothing loads
// from a component; a new `?L=` line anchor opens the location again.
//
// Loading (docs/features/navigation.md): a link's hover or focus preloads its page (`defaultPreload: "intent"`), which
// warms what the page shows into the device; a navigation warms it too, then opens it. The router keeps the previous
// page on screen until then, and Root's LoadingBar shows only if that takes longer than LOADING_DELAY_MS. A page whose
// files are still on their way after a second shows with skeletons in their place, never blank.

/**
 * What every route gets: the repository, its home, views, branch, terminal, issues, pull requests, runs, flows and secrets
 * layers, from main.tsx's `RouterProvider`.
 */
export interface RouterContext {
  /** The router performing this navigation, supplied by createAppRouter. */
  readonly router?: Pick<AnyRouter, "state" | "navigate">
  readonly repo: RepoView
  readonly home: HomeView
  readonly docs: DocsView
  readonly views: ViewsView
  readonly branch: BranchView
  readonly terminal: TerminalView
  readonly issues: IssuesLayer
  readonly pulls: PullsLayer
  readonly todos: TodosView
  readonly runs: RunsView
  readonly flows: FlowsUiView
  readonly plugins: PluginsView
  readonly domains: DomainsView
  readonly secrets: SecretsLayer
  readonly mcp?: McpView
  readonly profile?: ProfileView
  readonly workbench?: WorkbenchView
  readonly billing?: BillingView
  readonly fork?: ForkView
}

/**
 * A branch page's search: `?L=` as any repository page's; `?terminal`, which shows the branch's terminal: `me` for the
 * person's own, or a terminal's id to watch (decision 0013 §5); `?edit`, a file of the branch's working copy in the
 * live editor (docs/features/coedit.md#files); and `?compare`, what the published branch adds to its base
 * (docs/features/branch-publish.md#the-branch-page).
 */
const branchSearch = (
  search: Record<string, unknown>,
): { readonly L?: unknown; readonly terminal?: string; readonly edit?: string; readonly compare?: true; readonly pane?: "full" } => ({
  ...lineSearch(search),
  ...(typeof search.terminal === "string" && search.terminal !== "" ? { terminal: search.terminal } : {}),
  ...(typeof search.edit === "string" && search.edit !== "" ? { edit: search.edit } : {}),
  ...(search.compare !== undefined && search.compare !== false ? { compare: true as const } : {}),
  ...(search.pane === "full" ? { pane: "full" as const } : {}),
})

const blobSearch = (
  search: Record<string, unknown>,
): { readonly L?: unknown; readonly pane?: "full" } => ({
  ...lineSearch(search),
  ...(search.pane === "full" ? { pane: "full" as const } : {}),
})

/** How long a link must be hovered before its page preloads, so a pointer sweeping over a list preloads nothing. */
export const PRELOAD_DELAY_MS = 50

/** What a route's `beforeLoad` knows of the load it is part of. */
interface Load {
  /** A link's hover or focus, not a navigation. */
  readonly location: { readonly pathname: string; readonly searchStr: string; readonly hash: string }
  readonly preload: boolean
  /** Aborted once a newer navigation takes over. */
  readonly abortController: AbortController
}

/**
 * How long a navigation waits before its route's pending screen replaces the page shown: the router's own default.
 * Decision 0020 keeps the previous page until the next is ready, and a hovered link's warm usually makes that quick.
 */
export const PENDING_MS = 1_000

/** How long a pending screen, once shown, stays at least: the router's own default, so it never flashes. */
export const PENDING_MIN_MS = 500

/**
 * The page's first load has no previous page to keep: a route whose pending screen is no loading state (the issues
 * list's: its search box beside the first paint's rows) shows it as soon as the app renders, so a cold issues list
 * takes a search at once instead of seconds later, when its route resolves (proof (a), browserListSearchMs). Once a
 * load resolves, `PENDING_MS` and `PENDING_MIN_MS` apply.
 */
export const FIRST_LOAD_PENDING_MS = 0

/** On the first load the pending screen stands in for nothing, so a page that loaded replaces it at once. */
export const FIRST_LOAD_PENDING_MIN_MS = 0

/**
 * A route whose pending screen is a loading state (a skeleton, `aria-busy`): it keeps the router's usual wait on the
 * first load too, so a cold path that loads within it never paints one (e2e/fixtures.ts `watchForSpinners`).
 */
const LOADING_PENDING = { pendingMs: PENDING_MS, pendingMinMs: PENDING_MIN_MS } as const

/**
 * Every route opens what it shows in `beforeLoad`, never a loader: the router runs `beforeLoad` afresh for each
 * navigation and each preload, while a navigation adopts a loader a preload left in flight (router-core's flights), so
 * a loader can't tell a preload from the click that follows it. A preload only warms what the page shows; a navigation
 * warms it, then opens it, unless a newer navigation took over.
 */
const enter = async (load: Load, warm: () => unknown, open: () => unknown): Promise<void> => {
  await warm()
  if (load.preload || load.abortController.signal.aborted) return
  await open()
}

/**
 * A repository route's `enter`: warms and opens the page as `enter` does. A navigation, not a preload, asks ChatApi who
 * the person is on the repository (decision 0079) as it starts, for the header's links and the page's buttons.
 */
const enterRepo = (
  context: RouterContext,
  params: { readonly owner: string; readonly repo: string; readonly ref?: string; readonly _splat?: string },
  load: Load,
  warm: () => unknown,
  open: () => unknown,
): Promise<void> =>
  enter(load, async () => {
    // A navigation asks once, as it starts, beside the page's warm reads; a warm that needs the role joins this read.
    if (!load.preload) context.repo.actions.role(params.owner, params.repo, staysInRepository(shownPath(context), params))
    // The check runs beside the warm, never after it: in turn they added up (a cold issues list showed its search box a
    // second later than its warm allowed).
    const [, fileAtTree] = await Promise.all([
      warm(),
      load.location.pathname.split("/")[3] === "tree" && context.repo.actions.fileAtTree(params),
    ])
    // GitHub's spelling, when this tab knows it already; else the page adopts it once it does (`adoptSpelling`).
    const href = canonicalRepoHref(load.location, params, context.repo.actions.knownName(params.owner, params.repo) ?? undefined, fileAtTree)
    if (href !== undefined) throw redirect({ href, replace: true })
  }, async () => {
    await open()
    adoptSpelling(context, params, load)
  })

/**
 * GitHub's spelling of the repository's name that the navigation didn't know as it ran (`enterRepo`): once this tab's
 * About read settles, the URL takes it in place of the entry, unless the router shows another page by then. A
 * navigation never waits for it (AGENTS.md, instant chat): the About read tries a refusal again for up to three
 * attempts, and every repository page waited on it.
 */
const adoptSpelling = (
  context: RouterContext,
  params: { readonly owner: string; readonly repo: string },
  load: Load,
) => {
  if (context.repo.actions.knownName(params.owner, params.repo) !== undefined) return
  void context.repo.actions.canonicalName(params.owner, params.repo).then((canonical) => {
    const router = context.router
    if (router === undefined || load.abortController.signal.aborted) return
    const shown = router.state.location
    if (shown.pathname !== load.location.pathname) return
    const href = canonicalRepoHref(shown, params, canonical)
    if (href !== undefined) void router.navigate({ href, replace: true })
  }, () => undefined)
}

/**
 * The path of the page the router shows until this navigation resolves. A navigation that stays in its repository,
 * such as a file clicked in its tree, reuses who the person is there and its home when the tab holds a good answer for
 * each (`reuse` in `repo.actions.role` and `home.actions.open`).
 */
const shownPath = (context: RouterContext): string | undefined => context.router?.state.resolvedLocation?.pathname

/** Repository feature routes share the same frame, including on a direct visit. */
const enterRepository = (
  context: RouterContext,
  params: { readonly owner: string; readonly repo: string },
  load: Load,
  warm: () => unknown,
  open: () => unknown,
) => enterRepo(context, params, load,
  () => Promise.all([context.repo.actions.warmRoute("tree", params, {}), context.home.actions.warm(params.owner, params.repo), warm()]),
  () => {
    context.repo.actions.openRoute("tree", params, {})
    context.home.actions.open(params.owner, params.repo)
    return open()
  },
)

/** A page whose data is on the device already: nothing to warm. */
const local = () => undefined

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Root, notFoundComponent: RouteNotFound })

const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: ROUTE_PATHS.landing, component: Landing })

// Repository homes may still link /bug; use the same report form during client navigation.
const bugRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.bug,
  beforeLoad: () => { throw redirect({ href: "/app/bugs/report" }) },
})

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.app,
  component: AppScreen,
  // The home conversation (decision 0013 §5): a tab that showed a branch asks here again.
  beforeLoad: (load) =>
    enter(load, local, () =>
      Promise.all([
        load.context.branch.actions.leave(),
        load.context.branch.presence.actions.leave(),
        load.context.terminal.actions.show(null),
      ])),
})

/**
 * `/app/views/$viewId`: one view of a conversation at its full size (decision 0004 §6); `?conversation=` names the
 * branch conversation it belongs to (decision 0013 §1), none the home conversation's.
 */
const viewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.view,
  component: ViewScreen,
  validateSearch: (search: Record<string, unknown>): { readonly conversation?: string } =>
    typeof search.conversation === "string" && /^[0-9a-f-]{36}$/i.test(search.conversation)
      ? { conversation: search.conversation.toLowerCase() }
      : {},
  beforeLoad: (load) =>
    enter(load, local, () => load.context.views.actions.show(load.params.viewId, load.search.conversation)),
})

/** `/app/flows`: your own flows and drafts (decision 0014 §5). `app` is a reserved owner, so no repository matches. */
const flowsRoute = createRoute({ getParentRoute: () => rootRoute, path: ROUTE_PATHS.flows, component: FlowsScreen })
const flowsAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.flowsAlias,
  beforeLoad: () => { throw redirect({ to: "/app/flows" }) },
})

/** `/app/flows/new`: a new flow of your own; `?name=` drafts the next revision of the flow by that name. */
const newFlowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.newFlow,
  component: NewFlowScreen,
  pendingComponent: FlowPendingScreen,
  ...LOADING_PENDING,
  validateSearch: (search: Record<string, unknown>): { readonly name?: string } =>
    typeof search.name === "string" && search.name !== "" ? { name: search.name } : {},
  beforeLoad: (load) => enter(load, local, () => load.context.flows.actions.openNew(load.search.name)),
})

/** `/app/flows/drafts/$draftId`: one draft at its full size. */
const draftRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.draft,
  component: DraftScreen,
  pendingComponent: FlowPendingScreen,
  ...LOADING_PENDING,
  beforeLoad: (load) => enter(load, local, () => load.context.flows.actions.openDraft(load.params.draftId)),
})

/** `/app/flows/code/$name`: a flow's code, to read and edit. */
const codeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.code,
  component: CodeScreen,
  pendingComponent: FlowPendingScreen,
  ...LOADING_PENDING,
  beforeLoad: (load) => enter(load, local, () => load.context.flows.actions.openCode(load.params.name)),
})

/**
 * `/app/runs`: every run on this device and the runs on Cloudflare this person may read (decision 0014 §5, ruling
 * FLOW-13). `?flow=` lists one flow's runs; `?open=` shows one run opened in place, its jobs and steps.
 */
const runsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.runs,
  component: RunsScreen,
  validateSearch: runsSearch,
  beforeLoad: (load) =>
    enter(load, () => load.context.runs.actions.warmList(), () => load.context.runs.actions.openList(load.search.open)),
})

/** `/app/conversations`: your conversations, one per branch, synced to every device of yours. */
const conversationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.conversations,
  component: ConversationsScreen,
})

/**
 * Leaving a plugin's page hides its view, unless the next page already shows another: a plugin route that opened next
 * showed its own view first, and hiding here would leave that page without its keys.
 */
const hideView = (context: RouterContext, view: { readonly id: string } | undefined) => {
  if (view !== undefined) context.plugins.actions.hide(view.id)
}

/**
 * `/app/$plugin` and `/app/$plugin/<path>`: a plugin's view at its full size (decision 0017, `views`). The host shows it
 * while the route is open, so its keys and its strip act on it; a path no plugin declares is not found.
 */
const pluginRoute = (path: (typeof ROUTE_PATHS)["pluginIndex" | "pluginPath"]) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: PluginScreen,
    beforeLoad: ({ context, params, ...load }) => {
      const view = context.plugins.actions.viewAt(params.plugin, (params as { readonly _splat?: string })._splat ?? "")
      if (view === undefined) throw notFound()
      return enter(load, local, () => context.plugins.actions.show(view.id))
    },
    onLeave: ({ context, params }) =>
      hideView(context, context.plugins.actions.viewAt(params.plugin, (params as { readonly _splat?: string })._splat ?? "")),
  })
const pluginIndexRoute = pluginRoute(ROUTE_PATHS.pluginIndex)
const pluginPathRoute = pluginRoute(ROUTE_PATHS.pluginPath)

/**
 * `/$owner/$repo/-/$plugin` and `/$owner/$repo/-/$plugin/<path>`: a plugin's `repository` view (decision 0128 §8), on
 * the repository's page: the repository opens for its header, then the host shows the view. The `-` segment keeps every
 * plugin path apart from the core's repository routes; a path no plugin declares is not found.
 */
const repoPluginRoute = (path: (typeof ROUTE_PATHS)["repoPluginIndex" | "repoPluginPath"]) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: repoGated(RepoPluginScreen),
    beforeLoad: ({ context, params, ...load }) => {
      const view = context.plugins.actions.viewAt(params.plugin, (params as { readonly _splat?: string })._splat ?? "", "repository")
      if (view === undefined) throw notFound()
      return enterRepository(context, params, load, local, () => context.plugins.actions.show(view.id))
    },
    onLeave: ({ context, params }) =>
      hideView(
        context,
        context.plugins.actions.viewAt(params.plugin, (params as { readonly _splat?: string })._splat ?? "", "repository"),
      ),
  })
const repoPluginIndexRoute = repoPluginRoute(ROUTE_PATHS.repoPluginIndex)
const repoPluginPathRoute = repoPluginRoute(ROUTE_PATHS.repoPluginPath)

/** `/app/settings`: the deployment's settings, for an Admin; their rows sync to an Admin's devices. */
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.settings,
  component: SettingsScreen,
  beforeLoad: (load) => enter(load, local, () => {
    void load.context.mcp?.actions.loadTokens()
    void load.context.billing?.actions.load()
  }),
})

/** `/app/mcp/authorize`: OAuth 2.1 consent screen for connecting a local agent via MCP (docs/features/mcp.md). */
const mcpAuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.mcpAuthorize,
  component: McpAuthorizeScreen,
  beforeLoad: (load) => enter(load, local, () => void load.context.mcp?.actions.loadConsent(load.location.searchStr)),
})

const waitlistRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.waitlist,
  component: WaitlistScreen,
})

/** `/app/runs/$runId`: one run's page, read from this device's engine. */
const runRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.run,
  component: RunScreen,
  beforeLoad: (load) => enter(load, local, () => load.context.runs.actions.openRun(load.params.runId)),
  onLeave: ({ context, params }) => leaveRun(context, params.runId),
})

/** `/$owner`: a GitHub-style user or organization profile page (docs/features/profile.md). */
const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.profile,
  component: ProfileScreen,
  params: {
    parse: (params) => (isProfileOwner(params.owner) ? params : false as const),
    stringify: (params) => params,
  },
  validateSearch: profileSearch,
  beforeLoad: ({ context, params, search, ...load }) =>
    enter(
      load,
      async () => {
        await context.profile?.actions.warm(params.owner)
        const href = canonicalProfileHref(load.location, params.owner, context.profile?.actions.knownLogin(params.owner))
        if (href !== undefined) throw redirect({ href, replace: true })
      },
      () => {
        context.profile?.actions.open(params.owner, {
          tab: search.tab ?? "overview",
          search: search.q ?? "",
          sort: search.sort ?? "updated",
          filter: search.type ?? "all",
        })
        if (context.profile === undefined || context.profile.actions.knownLogin(params.owner) !== undefined) return
        void context.profile.actions.canonicalLogin(params.owner).then((canonical) => {
          const routerInstance = context.router
          if (routerInstance === undefined || load.abortController.signal.aborted) return
          const shown = routerInstance.state.location
          if (shown.pathname !== load.location.pathname) return
          const href = canonicalProfileHref(shown, params.owner, canonical)
          if (href !== undefined) void routerInstance.navigate({ href, replace: true })
        }, () => undefined)
      },
    ),
})

/**
 * `/$owner/$repo`: the repository's own home when it declares one (decision 0014 §4), else its root at its default
 * branch. Both the location and the home are warmed, then opened.
 */
const repoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.repo,
  component: repoGated(RepoHomeScreen),
  validateSearch: lineSearch,
  beforeLoad: ({ context, params, search, ...load }) => {
    // On a cold first load (no previous page on screen to preserve), open immediately instead of waiting up to
    // pageWait (1 s) for Electric's repositories shape before mounting RepoHomeScreen.
    const coldLoad = !load.preload && shownPath(context) === undefined
    return enterRepo(
      context,
      params,
      load,
      coldLoad
        ? local
        : () =>
            Promise.all([
              context.repo.actions.warmRoute("tree", params, search),
              context.home.actions.warm(params.owner, params.repo),
            ]),
      () => {
        context.repo.actions.openRoute("tree", params, search)
        context.home.actions.open(params.owner, params.repo)
        void context.fork?.actions.load(params.owner, params.repo)
      },
    )
  },
})

/** Repository browsing infrastructure: the same visible refs as the picker, at GitHub's branch-list URL. */
const branchesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.branches,
  component: repoGated(BranchesScreen),
  beforeLoad: ({ context, params, ...load }) =>
    enterRepo(context, params, load, () => context.repo.actions.warmRoute("tree", params, {}), () =>
      context.repo.actions.openRoute("tree", params, {})),
})

const workbenchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.workbench,
  component: repoGated(WorkbenchScreen),
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ context, params, ...load }) =>
    enterRepo(
      context,
      params,
      load,
      () => Promise.all([
        context.repo.actions.warmRoute("tree", params, {}),
        context.workbench?.actions.loadPlan(params.owner, params.repo) ?? Promise.resolve(),
      ]),
      () => {
        context.repo.actions.openRoute("tree", params, {})
        void context.workbench?.actions.loadPlan(params.owner, params.repo)
      },
    ),
})

/**
 * `/$owner/$repo/tree/$ref/$`: a directory at a branch or commit, and the branch's workspace (decision 0013 §5): its
 * conversation, its room, and its terminal under `?terminal`. The location is warmed; then the route opens it and
 * tracks the branch at once, joins the branch's room and says where on the page this person is; leaving the route
 * leaves the room. A preload only warms the files: it joins no room.
 */
const treeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.tree,
  component: repoGated(TreeScreen),
  pendingComponent: BranchPendingScreen,
  ...LOADING_PENDING,
  validateSearch: branchSearch,
  beforeLoad: ({ context, params, search, ...load }) =>
    enterRepo(context, params, load, () => Promise.all([context.repo.actions.warmRoute("tree", params, { L: search.L }), context.home.actions.warm(params.owner, params.repo)]), () =>
      Promise.all([
        context.repo.actions.openRoute("tree", params, { L: search.L }),
        context.home.actions.open(params.owner, params.repo, staysInRepository(shownPath(context), params)),
        context.todos.actions.warm(params.owner, params.repo),
        openBranchPage(context.branch, context.terminal, load.abortController.signal, params, search),
      ])),
  onLeave: ({ context, abortController }) => {
    abortController.abort()
    leaveWorkspace(context)
  },
})

/**
 * `/$owner/$repo/blob/$ref/$`: a file at a branch or commit, `?L=<n>` or `?L=<a>-<b>` marking lines, in the branch's
 * workspace as the tree route opens it, so the conversation stays beside a file the agent opened (`file/open`,
 * docs/features/files.md); the home is opened for its tabs.
 */
const blobRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.blob,
  component: repoGated(BlobScreen),
  pendingComponent: BranchPendingScreen,
  ...LOADING_PENDING,
  validateSearch: blobSearch,
  beforeLoad: ({ context, params, search, ...load }) =>
    enterRepo(context, params, load, () => context.repo.actions.warmRoute("blob", params, search), () =>
      Promise.all([
        context.repo.actions.openRoute("blob", params, search),
        context.home.actions.open(params.owner, params.repo, staysInRepository(shownPath(context), params)),
        openBranchPage(context.branch, context.terminal, load.abortController.signal, params, params._splat === undefined ? {} : { file: params._splat }),
      ])),
  onLeave: ({ context, abortController }) => {
    abortController.abort()
    leaveWorkspace(context)
  },
})

/**
 * Leaving a branch's directory or file page leaves its room and its live editor, unless the router now shows a
 * directory or file page: that page's `beforeLoad` already joined its own branch's room, or left the room for a ref
 * that isn't a branch, and showed or hid its editor. A route's `onLeave` runs after the next route opened (router-core
 * `runRouteLifecycle`), so leaving here would undo what the next page just joined.
 */
const leaveWorkspace = (context: RouterContext) => {
  const next = context.router?.state.matches.at(-1)?.routeId
  if (next === treeRoute.id || next === blobRoute.id) return
  void context.branch.presence.actions.leave()
  void context.branch.coedit.actions.hideFiles()
  void context.branch.publishing.actions.show(null)
  void context.terminal.actions.show(null)
}

/**
 * `/$owner/$repo/raw/$ref/$`: GitHub's raw path. Once the ref resolves, the page loads RepoApi's raw route of the file
 * at its commit in place of the app (a full document load, `reloadDocument`); until then, or when there is nothing to
 * load, it shows the file's view, which says why.
 */
const rawRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.raw,
  component: repoGated(RepoScreen),
  // Nothing to warm: a preload would load the raw file in place of the app.
  beforeLoad: ({ context, params, ...load }) =>
    enterRepo(context, params, load, local, async () => {
      context.home.actions.open(params.owner, params.repo)
      const href = await context.repo.actions.rawRoute(params)
      if (href !== undefined) throw redirect({ href, reloadDocument: true })
    }),
})

/**
 * `/$owner/$repo/docs` and `/$owner/$repo/docs/$`: the repository's docs (docs/features/docs.md), its index or one page,
 * the splat being the page's path without its leading slash. The docs are warmed, then opened; the repository and its
 * home are opened too, for the header and the tabs.
 */
const docsBeforeLoad = (
  { context, params, ...load }: Load & {
    readonly context: RouterContext
    readonly params: { readonly owner: string; readonly repo: string; readonly _splat?: string | undefined }
  },
) => {
  const path = pathOfSplat(params._splat)
  return enterRepo(
    context,
    params,
    load,
    () =>
      Promise.all([
        context.docs.actions.warm(params.owner, params.repo, path),
        context.home.actions.warm(params.owner, params.repo),
      ]),
    () => {
      context.repo.actions.openRoute("tree", { owner: params.owner, repo: params.repo }, {})
      context.home.actions.open(params.owner, params.repo)
      context.docs.actions.open(params.owner, params.repo, path)
    },
  )
}

const docsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.docs,
  component: repoGated(DocsScreen),
  beforeLoad: docsBeforeLoad,
})

const docsPageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.docsPage,
  component: repoGated(DocsScreen),
  beforeLoad: docsBeforeLoad,
})

/**
 * `/$owner/$repo/issues`: the repository's issues (decision 0012 §6). The route opens its stack too, so each issue shows
 * the TODOs made from it; a preload starts both syncs.
 */
const issuesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.issues,
  component: repoGated(IssuesScreen),
  pendingComponent: IssuesPendingScreen,
  validateSearch: (search) => ({ ...commitmentSearch(search), ...listSearch(search), ...workSearch(search) }),
  beforeLoad: ({ context, params, search, ...load }) => {
    if (!load.preload) context.issues.actions.restoreSearch(params.owner, params.repo, search.q)
    return enterRepository(context, params,
      load,
      () => Promise.all([context.issues.actions.warm(params.owner, params.repo), context.todos.actions.warm(params.owner, params.repo)]),
      () =>
        Promise.all([
          context.issues.actions.open(params.owner, params.repo),
          context.todos.actions.open(params.owner, params.repo),
        ]),
    )
  },
})

/** `/$owner/$repo/issues/new`: the new-issue form. */
const newIssueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.newIssue,
  component: repoGated(NewIssueScreen),
  validateSearch: (search: Record<string, unknown>): { readonly write?: string } =>
    typeof search.write === "string" && /^[0-9a-f-]{36}$/i.test(search.write) ? { write: search.write } : {},
  beforeLoad: ({ context, params, search, ...load }) =>
    enterRepository(context, params, load, () => context.issues.actions.warm(params.owner, params.repo), () => context.issues.actions.open(params.owner, params.repo, undefined, search.write ?? null)),
})

/** `/$owner/$repo/issues/$number`: one issue, and the TODOs made from it; any other `$number` matches no route. */
const issueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.issue,
  component: repoGated(IssueScreen),
  pendingComponent: IssuePendingScreen,
  params: {
    parse: (params) => {
      const number = issueNumberOf(params.number)
      return number === undefined ? false : { ...params, number }
    },
    stringify: (params) => ({ ...params, number: String(params.number) }),
  },
  beforeLoad: ({ context, params, ...load }) => {
    if (!load.preload) context.issues.actions.readIssue(params.owner, params.repo, params.number)
    return enterRepository(
      context,
      params,
      load,
      () => Promise.all([context.issues.actions.warm(params.owner, params.repo, params.number), context.todos.actions.warm(params.owner, params.repo)]),
      () =>
        Promise.all([
          context.issues.actions.open(params.owner, params.repo, params.number),
          context.todos.actions.open(params.owner, params.repo),
        ]),
    )
  },
})

/**
 * `/$owner/$repo/actions`: the repository's runs on Cloudflare (docs/features/actions.md); Electric keeps them. Its Run
 * card runs a flow by hand. A preload syncs the runs only; only a navigation reads the flows into the Run form, so a
 * hovered Runs link keeps the chosen flow and branch and never points the form at another repository.
 */
const actionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.actions,
  component: repoGated(ActionsScreen),
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params, load, () => context.runs.actions.warmRepoRuns(params.owner, params.repo), () => context.runs.actions.openRepoRuns(params.owner, params.repo)),
  // A Run still answering no longer moves a tab that left (docs/features/actions.md#running-a-flow-by-hand).
  onLeave: ({ context }) => context.runs.actions.closeRepoRuns(),
})

/** `/$owner/$repo/actions/runs/$runId`: one of them, its jobs and their logs, read and followed on Cloudflare. */
const actionRunRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.actionRun,
  component: repoGated(ActionRunScreen),
  validateSearch: runOriginSearch,
  beforeLoad: (load) =>
    enterRepo(load.context, load.params, load, local, () =>
      load.context.runs.actions.openRun(load.params.runId, { owner: load.params.owner, name: load.params.repo })),
  onLeave: ({ context, params }) => leaveRun(context, params.runId),
})

/**
 * The destination's beforeLoad opens its run before the departing route's onLeave. Both run URLs may name the same
 * run, so only close it when the destination is outside the run pages.
 */
const leaveRun = (context: RouterContext, runId: string) => {
  const next = context.router?.state.matches.at(-1)?.routeId
  if (next === runRoute.id || next === actionRunRoute.id) return
  context.runs.actions.closeRun(runId)
}

/** `/$owner/$repo/pulls`: the repository's pull requests (decision 0012 §6). */
const pullsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.pulls,
  component: repoGated(PullsScreen),
  validateSearch: listSearch,
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params, load, () => context.pulls.actions.warm(params.owner, params.repo), () => context.pulls.actions.open(params.owner, params.repo)),
})

/** A pull request's number in its path, as an issue's is; any other matches no route. */
const pullParams = {
  parse: (params: { readonly owner: string; readonly repo: string; readonly number: string }) => {
    const number = issueNumberOf(params.number)
    return number === undefined ? false as const : { ...params, number }
  },
  stringify: (params: { readonly owner: string; readonly repo: string; readonly number: number }) => ({
    ...params,
    number: String(params.number),
  }),
}

/** GitHub-style plural item links open the canonical pull request page. */
const pluralPullRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.pluralPull,
  params: pullParams,
  beforeLoad: ({ params, location }) => {
    throw redirect({ to: "/$owner/$repo/pull/$number", params, replace: true, hash: location.hash })
  },
})

/** `/$owner/$repo/pull/$number`: one pull request's conversation, with Merge for a Maintainer. */
const pullRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.pull,
  component: repoGated(() => <PullScreen tab="conversation" />),
  params: pullParams,
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params, load, () => context.pulls.actions.warm(params.owner, params.repo, params.number), () => context.pulls.actions.open(params.owner, params.repo, params.number)),
})

/** `/$owner/$repo/pull/$number/$tab`: its commits, its checks (the Smithers runs on its head), or its files. */
const pullTabRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.pullTab,
  component: repoGated(function PullTab() {
    const { tab } = pullTabRoute.useParams()
    return <PullScreen tab={tab} />
  }),
  params: {
    parse: (params: { readonly owner: string; readonly repo: string; readonly number: string; readonly tab: string }) => {
      const number = issueNumberOf(params.number)
      const tab = (PULL_TABS as ReadonlyArray<string>).includes(params.tab) && params.tab !== "conversation"
        ? params.tab as PullTab
        : undefined
      return number === undefined || tab === undefined ? false as const : { ...params, number, tab }
    },
    stringify: (params: { readonly owner: string; readonly repo: string; readonly number: number; readonly tab: PullTab }) => ({
      ...params,
      number: String(params.number),
    }),
  },
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(
      context,
      params,
      load,
      () => context.pulls.actions.warm(params.owner, params.repo, params.number),
      () => context.pulls.actions.open(params.owner, params.repo, params.number, params.tab),
    ),
  onLeave: ({ context, params }) => {
    if (params.tab === "files") context.pulls.actions.closeFiles(params.owner, params.repo, params.number)
  },
})

/**
 * `/$owner/$repo/settings`: the repository's settings, for a Maintainer or Admin (decision 0039): its custom domains,
 * which sync while the page shows. Anyone else sees the page's header alone, and ChatApi gives them no rows.
 */
const repoSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.repoSettings,
  component: repoGated(RepoSettingsScreen),
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params, load, local, () => context.domains.actions.open(params.owner, params.repo)),
})

/**
 * `/$owner/$repo/stack`: the repository's stack of TODOs (decision 0016 §4), as GitHub's issue list: the open TODOs in
 * merge order, or with `?state=closed` the merged and dropped ones.
 */
const stackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.stack,
  component: repoGated(StackScreen),
  validateSearch: (search: Record<string, unknown>): { readonly state?: StackFilter } =>
    stackFilterOf(search.state) === "closed" ? { state: "closed" } : {},
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params,
      load,
      () => context.todos.actions.warm(params.owner, params.repo),
      () => context.todos.actions.open(params.owner, params.repo),
    ),
})

/** `/$owner/$repo/stack/$number`: TODO `T<number>`'s page, as GitHub's issue page; any other `$number` matches no route. */
const todoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.todo,
  component: repoGated(TodoScreen),
  params: {
    parse: (params) => {
      const number = todoNumberOf(params.number)
      return number === undefined ? false : { ...params, number }
    },
    stringify: (params) => ({ ...params, number: String(params.number) }),
  },
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(
      context,
      params,
      load,
      () => context.todos.actions.warm(params.owner, params.repo),
      () => context.todos.actions.open(params.owner, params.repo, params.number),
    ),
})

/**
 * `/$owner/$repo/settings/secrets`: the repository's secrets by name, for a Member or above; an Admin adds, rotates and
 * deletes them (docs/features/secrets.md#the-secrets-page).
 */
const secretsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.secrets,
  component: repoGated(SecretsScreen),
  beforeLoad: ({ context, params, ...load }) =>
    enterRepository(context, params,
      load,
      () => context.secrets.actions.warm(params.owner, params.repo),
      () => context.secrets.actions.open(params.owner, params.repo),
    ),
})

// Compatibility URLs use router redirects before opening a feature or starting its work.
const settingsAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.settingsAlias,
  beforeLoad: () => { throw redirect({ to: "/app/settings", replace: true }) },
})
const secretsAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.secretsAlias,
  beforeLoad: ({ params }) => { throw redirect({ to: "/$owner/$repo/settings/secrets", params, replace: true }) },
})
const actionsAliasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROUTE_PATHS.actionsAlias,
  beforeLoad: ({ params }) => { throw redirect({ to: "/$owner/$repo/runs", params, replace: true }) },
})

const routeTree = rootRoute.addChildren([
  landingRoute,
  bugRoute,
  appRoute,
  viewRoute,
  flowsRoute,
  flowsAliasRoute,
  newFlowRoute,
  draftRoute,
  codeRoute,
  runsRoute,
  conversationsRoute,
  runRoute,
  settingsRoute,
  mcpAuthorizeRoute,
  waitlistRoute,
  settingsAliasRoute,
  secretsAliasRoute,
  actionsAliasRoute,
  pluginIndexRoute,
  pluginPathRoute,
  repoPluginIndexRoute,
  repoPluginPathRoute,
  repoSettingsRoute,
  profileRoute,
  repoRoute,
  treeRoute,
  blobRoute,
  branchesRoute,
  workbenchRoute,
  rawRoute,
  docsRoute,
  docsPageRoute,
  issuesRoute,
  newIssueRoute,
  issueRoute,
  pullsRoute,
  actionsRoute,
  actionRunRoute,
  pluralPullRoute,
  pullRoute,
  pullTabRoute,
  stackRoute,
  todoRoute,
  secretsRoute,
])

/** Builds an app router whose route context always reads this instance's navigation state. */

export const createAppRouter = (options: {
  readonly context?: RouterContext
  readonly history?: RouterHistory
  readonly origin?: string
  readonly isServer?: boolean
} = {}) => {
  const appRouter = createRouter({
    routeTree,
    // A page that fails to load or render shows Retry in the shell; React reports the error (main.tsx).
    defaultErrorComponent: RouteError,
    // A link's hover or focus preloads its page: its route's `beforeLoad` warms what it shows (`enter`).
    defaultPreload: "intent",
    defaultPreloadDelay: PRELOAD_DELAY_MS,
    defaultPendingMs: FIRST_LOAD_PENDING_MS,
    defaultPendingMinMs: FIRST_LOAD_PENDING_MIN_MS,
    // main.tsx's `RouterProvider` gives the real one before the first load.
    context: {
      repo: undefined!,
      home: undefined!,
      docs: undefined!,
      views: undefined!,
      branch: undefined!,
      terminal: undefined!,
      issues: undefined!,
      pulls: undefined!,
      todos: undefined!,
      plugins: undefined!,
      runs: undefined!,
      flows: undefined!,
      domains: undefined!,
      secrets: undefined!,
    },
    ...options,
  })
  appRouter.update({ context: { ...appRouter.options.context, router: appRouter } })
  const firstResolved = appRouter.subscribe("onResolved", () => {
    firstResolved()
    appRouter.update({ ...appRouter.options, defaultPendingMs: PENDING_MS, defaultPendingMinMs: PENDING_MIN_MS })
  })
  return appRouter
}

export const router = createAppRouter()

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
