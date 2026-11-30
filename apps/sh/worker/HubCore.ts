import { Effect } from "effect"
import {
  ChangesetConflictError,
  ChangesetNotFoundError,
  ForbiddenError,
  HubTransportError,
  QuotaExceededError,
  SandboxNotFoundError,
} from "../src/protocol/Errors.ts"
import {
  type Changeset,
  type CommitInfo,
  type CreateChangesetRequest,
  type DriverLease,
  type ForkSandboxRequest,
  type OpenSandboxRequest,
  type QuotaUsage,
  type RecordCommitRequest,
  type Sandbox,
  type User,
  repoSlug,
} from "../src/protocol/Schemas.ts"
import { emptyLease } from "./DriverLease.ts"
import { noRepositoryAdmission, requireRepositoryAdmission, type RepositoryAdmission } from "./RepositoryAdmission.ts"
import {
  buildQuotaUsage,
  checkForkQuota,
  checkSandboxCreateQuota,
  DEFAULT_QUOTA_LIMITS,
  type QuotaLimits,
  requireDriveSandbox,
  requireMaintainer,
} from "./Policy.ts"

export interface UserUsageCounters {
  readonly forksToday: number
  readonly computeMinutesToday: number
  readonly dayKey: string
}

export interface HubStore {
  readonly listSandboxes: () => Effect.Effect<ReadonlyArray<Sandbox>>
  readonly getSandbox: (id: string) => Effect.Effect<Sandbox | null>
  readonly saveSandbox: (sandbox: Sandbox) => Effect.Effect<void>
  readonly listChangesets: (repoKey?: string) => Effect.Effect<ReadonlyArray<Changeset>>
  readonly getChangeset: (id: string) => Effect.Effect<Changeset | null>
  readonly saveChangeset: (changeset: Changeset) => Effect.Effect<void>
  readonly getUsage: (userId: string, dayKey: string) => Effect.Effect<UserUsageCounters>
  readonly saveUsage: (userId: string, usage: UserUsageCounters) => Effect.Effect<void>
}

export const makeMemoryHubStore = (): HubStore => {
  const sandboxes = new Map<string, Sandbox>()
  const changesets = new Map<string, Changeset>()
  const usage = new Map<string, UserUsageCounters>()

  return {
    listSandboxes: () => Effect.sync(() => [...sandboxes.values()]),
    getSandbox: (id) => Effect.sync(() => sandboxes.get(id) ?? null),
    saveSandbox: (sb) =>
      Effect.sync(() => {
        sandboxes.set(sb.id, sb)
      }),
    listChangesets: (repoKey) =>
      Effect.sync(() => {
        const all = [...changesets.values()]
        const filtered = repoKey
          ? all.filter((c) => repoSlug(c.repo.org, c.repo.repo) === repoKey.toLowerCase())
          : all
        return filtered.sort((a, b) => a.stackIndex - b.stackIndex || a.createdAt - b.createdAt)
      }),
    getChangeset: (id) => Effect.sync(() => changesets.get(id) ?? null),
    saveChangeset: (cs) =>
      Effect.sync(() => {
        changesets.set(cs.id, cs)
      }),
    getUsage: (userId, dayKey) =>
      Effect.sync(() => {
        const current = usage.get(userId)
        if (!current || current.dayKey !== dayKey) {
          return { forksToday: 0, computeMinutesToday: 0, dayKey }
        }
        return current
      }),
    saveUsage: (userId, next) =>
      Effect.sync(() => {
        usage.set(userId, next)
      }),
  }
}

const dayKeyOf = (now: number): string => new Date(now).toISOString().slice(0, 10)

const randomId = (prefix: string): string => {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}-${raw}`
}

const sanitizeBranch = (raw: string): string =>
  raw
    .trim()
    .replace(/[^a-zA-Z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "fork"

export interface HubCoreOptions {
  readonly store: HubStore
  readonly admission?: RepositoryAdmission
  readonly prepareRepository?: (user: User, org: string, repo: string) => Effect.Effect<void, ForbiddenError | HubTransportError>
  readonly prepareFork?: (user: User, source: Sandbox, fork: Sandbox) => Effect.Effect<void, ForbiddenError | HubTransportError>
  readonly limits?: QuotaLimits
  readonly now?: () => number
}

export class HubCore {
  readonly admission: RepositoryAdmission
  readonly #store: HubStore
  readonly #limits: QuotaLimits
  readonly #now: () => number
  readonly #prepareRepository: HubCoreOptions["prepareRepository"]
  readonly #prepareFork: HubCoreOptions["prepareFork"]
  readonly preparesForks: boolean

  constructor(options: HubCoreOptions) {
    this.admission = options.admission ?? noRepositoryAdmission
    this.#store = options.store
    this.#limits = options.limits ?? DEFAULT_QUOTA_LIMITS
    this.#now = options.now ?? (() => Date.now())
    this.#prepareRepository = options.prepareRepository
    this.#prepareFork = options.prepareFork
    this.preparesForks = options.prepareFork !== undefined
  }

  quotaOf(user: User): Effect.Effect<QuotaUsage> {
    const self = this
    return Effect.gen(function* () {
      const now = self.#now()
      const dayKey = dayKeyOf(now)
      const [allSandboxes, counters] = yield* Effect.all([
        self.#store.listSandboxes(),
        self.#store.getUsage(user.id, dayKey),
      ])
      const activeSandboxes = allSandboxes.filter(
        (s) => s.ownerId === user.id && !s.isMain && s.status !== "stopped" &&
          (s.repo === null || self.admission.isApproved(s.repo.org, s.repo.repo)),
      ).length
      return buildQuotaUsage(
        user,
        {
          activeSandboxes,
          forksToday: counters.forksToday,
          computeMinutesToday: counters.computeMinutesToday,
        },
        self.#limits,
      )
    })
  }

  listSandboxes(
    user: User,
    filter?: { readonly org?: string; readonly repo?: string; readonly kind?: "empty" | "repo" },
  ): Effect.Effect<ReadonlyArray<Sandbox>> {
    const self = this
    return Effect.gen(function* () {
      const all = yield* self.#store.listSandboxes()
      return all
        .filter((s) => {
          if (s.status === "stopped") return false
          if (s.repo && !self.admission.isApproved(s.repo.org, s.repo.repo)) return false
          if (filter?.kind && s.kind !== filter.kind) return false
          if (filter?.org && filter?.repo) {
            return (
              s.repo !== null &&
              repoSlug(s.repo.org, s.repo.repo) === repoSlug(filter.org, filter.repo)
            )
          }
          if (s.kind === "empty") return s.ownerId === user.id || user.role === "maintainer"
          return true
        })
        .sort((a, b) => Number(b.isMain) - Number(a.isMain) || b.updatedAt - a.updatedAt)
    })
  }

  getSandbox(sandboxId: string): Effect.Effect<Sandbox, SandboxNotFoundError | ForbiddenError> {
    const self = this
    return Effect.gen(function* () {
      const sb = yield* self.#store.getSandbox(sandboxId)
      if (!sb) return yield* Effect.fail(new SandboxNotFoundError({ sandboxId }))
      if (sb.repo) yield* requireRepositoryAdmission(self.admission, sb.repo.org, sb.repo.repo)
      return sb
    })
  }

  openSandbox(
    user: User,
    req: OpenSandboxRequest,
  ): Effect.Effect<Sandbox, QuotaExceededError | ForbiddenError | HubTransportError> {
    const self = this
    return Effect.gen(function* () {
      const now = self.#now()
      const all = yield* self.#store.listSandboxes()

      if (req.kind === "empty") {
        // Reuse the user's most recent active empty sandbox if one already exists
        const existing = all.find(
          (s) => s.kind === "empty" && s.ownerId === user.id && s.status !== "stopped",
        )
        if (existing) return existing

        const quota = yield* self.quotaOf(user)
        yield* checkSandboxCreateQuota(user, quota)

        const sandbox: Sandbox = {
          id: randomId("sb"),
          kind: "empty",
          repo: null,
          branch: "scratch",
          isMain: false,
          parentSandboxId: null,
          ownerId: user.id,
          ownerLogin: user.login,
          status: "ready",
          headCommit: null,
          commits: [],
          lease: emptyLease(),
          createdAt: now,
          updatedAt: now,
        }
        yield* self.#store.saveSandbox(sandbox)
        return sandbox
      }

      const org = (req.org ?? "").trim().toLowerCase()
      const repo = (req.repo ?? "").trim().toLowerCase().replace(/\.git$/, "")
      if (!org || !repo) {
        return yield* Effect.fail(
          new ForbiddenError({
            code: "invalid_repo",
            message: "Repository org and name are required.",
          }),
        )
      }

      const targetBranch = req.branch?.trim() || "main"
      yield* requireRepositoryAdmission(self.admission, org, repo)
      if (self.#prepareRepository) yield* self.#prepareRepository(user, org, repo)
      const isMain = targetBranch === "main"
      const slug = repoSlug(org, repo)

      const existing = all.find(
        (s) =>
          s.kind === "repo" &&
          s.repo !== null &&
          repoSlug(s.repo.org, s.repo.repo) === slug &&
          s.branch === targetBranch &&
          s.status !== "stopped",
      )
      if (existing) return existing

      // Non-maintainers can view/initialize the shared main sandbox (read-only),
      // while personal branch sandboxes count against quota.
      if (!isMain) {
        const quota = yield* self.quotaOf(user)
        yield* checkSandboxCreateQuota(user, quota)
      }

      const sandbox: Sandbox = {
        id: isMain ? `main-${org.toLowerCase()}-${repo.toLowerCase()}` : randomId("sb"),
        kind: "repo",
        repo: { org, repo, defaultBranch: "main" },
        branch: targetBranch,
        isMain,
        parentSandboxId: null,
        ownerId: user.id,
        ownerLogin: user.login,
        status: "ready",
        headCommit: null,
        commits: [],
        lease: emptyLease(),
        createdAt: now,
        updatedAt: now,
      }
      yield* self.#store.saveSandbox(sandbox)
      return sandbox
    })
  }

  forkSandbox(
    user: User,
    req: ForkSandboxRequest,
  ): Effect.Effect<Sandbox, SandboxNotFoundError | QuotaExceededError | ForbiddenError | HubTransportError> {
    const self = this
    return Effect.gen(function* () {
      const source = yield* self.getSandbox(req.sourceSandboxId)
      const quota = yield* self.quotaOf(user)
      yield* checkForkQuota(user, quota)

      const now = self.#now()
      const dayKey = dayKeyOf(now)
      const counters = yield* self.#store.getUsage(user.id, dayKey)
      const branchName = sanitizeBranch(
        req.branch ?? `${user.login}/${randomId("fork").slice(5)}`,
      )

      const forked: Sandbox = {
        id: randomId("sb"),
        kind: source.kind,
        repo: source.repo,
        branch: branchName,
        isMain: false,
        parentSandboxId: source.id,
        ownerId: user.id,
        ownerLogin: user.login,
        status: "ready",
        headCommit: source.headCommit,
        commits: [...source.commits],
        lease: emptyLease(),
        createdAt: now,
        updatedAt: now,
      }
      if (self.#prepareFork) yield* self.#prepareFork(user, source, forked)
      yield* self.#store.saveSandbox(forked)
      yield* self.#store.saveUsage(user.id, {
        ...counters,
        forksToday: counters.forksToday + 1,
      })
      return forked
    })
  }

  stopSandbox(
    user: User,
    sandboxId: string,
  ): Effect.Effect<Sandbox, SandboxNotFoundError | ForbiddenError> {
    const self = this
    return Effect.gen(function* () {
      const sb = yield* self.getSandbox(sandboxId)
      if (sb.isMain) {
        return yield* Effect.fail(
          new ForbiddenError({
            code: "cannot_stop_main",
            message: "The main branch sandbox cannot be deleted.",
          }),
        )
      }
      yield* requireDriveSandbox(user, sb)
      const stopped: Sandbox = {
        ...sb,
        status: "stopped",
        lease: emptyLease(),
        updatedAt: self.#now(),
      }
      yield* self.#store.saveSandbox(stopped)
      return stopped
    })
  }

  /**
   * Committing inside a sandbox is the same thing as committing on the hub itself:
   * - Validates drive permission (main branch is maintainer-only).
   * - Appends the commit to the sandbox's canonical hub branch state.
   * - Keeps any open changeset attached to this sandbox in sync automatically.
   */
  recordCommit(
    user: User,
    sandboxId: string,
    req: RecordCommitRequest,
  ): Effect.Effect<
    { readonly sandbox: Sandbox; readonly commit: CommitInfo },
    SandboxNotFoundError | ForbiddenError
  > {
    const self = this
    return Effect.gen(function* () {
      const sb = yield* self.getSandbox(sandboxId)
      yield* requireDriveSandbox(user, sb)

      const now = self.#now()
      const commit: CommitInfo = {
        sha: req.sha,
        message: req.message,
        author: req.author || user.login,
        branch: req.branch || sb.branch,
        timestamp: req.timestamp ?? now,
      }

      const nextSandbox: Sandbox = {
        ...sb,
        headCommit: commit,
        commits: [...sb.commits, commit],
        updatedAt: now,
      }
      yield* self.#store.saveSandbox(nextSandbox)

      if (sb.repo) {
        const repoKey = repoSlug(sb.repo.org, sb.repo.repo)
        const changesets = yield* self.#store.listChangesets(repoKey)
        for (const cs of changesets) {
          if (cs.sandboxId === sb.id && cs.status === "open") {
            yield* self.#store.saveChangeset({
              ...cs,
              commits: [...cs.commits, commit],
            })
          }
        }
      }

      return { sandbox: nextSandbox, commit }
    })
  }

  updateLease(
    sandboxId: string,
    updater: (lease: DriverLease) => DriverLease,
  ): Effect.Effect<Sandbox, SandboxNotFoundError | ForbiddenError> {
    const self = this
    return Effect.gen(function* () {
      const sb = yield* self.getSandbox(sandboxId)
      const next: Sandbox = {
        ...sb,
        lease: updater(sb.lease),
        updatedAt: self.#now(),
      }
      yield* self.#store.saveSandbox(next)
      return next
    })
  }

  listChangesets(
    org: string,
    repo: string,
  ): Effect.Effect<ReadonlyArray<Changeset>, ForbiddenError> {
    return requireRepositoryAdmission(this.admission, org, repo).pipe(Effect.flatMap(() => this.#store.listChangesets(repoSlug(org, repo))))
  }

  createChangeset(
    user: User,
    req: CreateChangesetRequest,
  ): Effect.Effect<
    Changeset,
    SandboxNotFoundError | ForbiddenError | ChangesetNotFoundError | ChangesetConflictError
  > {
    const self = this
    return Effect.gen(function* () {
      const sb = yield* self.getSandbox(req.sandboxId)
      yield* requireDriveSandbox(user, sb)

      if (!sb.repo) {
        return yield* Effect.fail(
          new ChangesetConflictError({
            message: "Empty scratch sandboxes do not belong to a repository. Open a repo sandbox to create a changeset.",
          }),
        )
      }
      if (sb.isMain) {
        return yield* Effect.fail(
          new ChangesetConflictError({
            message: "Commits in the main sandbox land directly on main; fork a sandbox to create a stacked changeset.",
          }),
        )
      }

      let baseBranch = sb.repo.defaultBranch
      let stackIndex = 0
      let parentChangesetId: string | null = req.parentChangesetId ?? null

      if (parentChangesetId) {
        const parent = yield* self.#store.getChangeset(parentChangesetId)
        if (!parent) {
          return yield* Effect.fail(new ChangesetNotFoundError({ changesetId: parentChangesetId }))
        }
        if (repoSlug(parent.repo.org, parent.repo.repo) !== repoSlug(sb.repo.org, sb.repo.repo)) {
          return yield* Effect.fail(
            new ChangesetConflictError({
              message: "Parent changeset belongs to a different repository.",
            }),
          )
        }
        baseBranch = parent.status === "merged" ? sb.repo.defaultBranch : parent.branch
        stackIndex = parent.stackIndex + 1
      } else if (sb.parentSandboxId) {
        // Automatically stack onto an open changeset if this sandbox was forked from one!
        const repoChangesets = yield* self.#store.listChangesets(repoSlug(sb.repo.org, sb.repo.repo))
        const inferredParent = repoChangesets.find(
          (c) => c.sandboxId === sb.parentSandboxId && c.status === "open",
        )
        if (inferredParent) {
          parentChangesetId = inferredParent.id
          baseBranch = inferredParent.branch
          stackIndex = inferredParent.stackIndex + 1
        }
      }

      const now = self.#now()
      const changeset: Changeset = {
        id: randomId("cs"),
        repo: sb.repo,
        sandboxId: sb.id,
        branch: sb.branch,
        baseBranch,
        parentChangesetId,
        title: req.title.trim() || sb.branch,
        status: "open",
        commits: [...sb.commits],
        authorId: user.id,
        authorLogin: user.login,
        stackIndex,
        createdAt: now,
        mergedAt: null,
      }
      yield* self.#store.saveChangeset(changeset)
      return changeset
    })
  }

  mergeChangeset(
    user: User,
    changesetId: string,
  ): Effect.Effect<
    { readonly changeset: Changeset; readonly mainSandbox: Sandbox },
    ChangesetNotFoundError | ForbiddenError | ChangesetConflictError | HubTransportError
  > {
    const self = this
    return Effect.gen(function* () {
      yield* requireMaintainer(user, "merge changesets into main")

      const cs = yield* self.#store.getChangeset(changesetId)
      if (!cs) return yield* Effect.fail(new ChangesetNotFoundError({ changesetId }))
      if (cs.status !== "open") {
        return yield* Effect.fail(
          new ChangesetConflictError({
            message: `Changeset ${cs.id} is already ${cs.status}.`,
          }),
        )
      }

      if (cs.parentChangesetId) {
        const parent = yield* self.#store.getChangeset(cs.parentChangesetId)
        if (parent && parent.status !== "merged") {
          return yield* Effect.fail(
            new ChangesetConflictError({
              message: `Merge parent changeset "${parent.title}" (${parent.id}) before merging "${cs.title}".`,
            }),
          )
        }
      }

      const now = self.#now()
      const mainSandbox = yield* self.openSandbox(user, {
        kind: "repo",
        org: cs.repo.org,
        repo: cs.repo.repo,
        branch: cs.repo.defaultBranch,
      }).pipe(Effect.orDie)

      // Deduplicate commits already on main and land this changeset's commits onto main
      const existingShas = new Set(mainSandbox.commits.map((c) => c.sha))
      const incoming = cs.commits
        .filter((c) => !existingShas.has(c.sha))
        .map((c) => ({ ...c, branch: cs.repo.defaultBranch }))

      const mergeCommit: CommitInfo =
        incoming.length > 0
          ? incoming[incoming.length - 1]!
          : {
              sha: randomId("m").replace("m-", ""),
              message: `Merge changeset ${cs.title} (${cs.branch})`,
              author: user.login,
              branch: cs.repo.defaultBranch,
              timestamp: now,
            }

      const updatedMain: Sandbox = {
        ...mainSandbox,
        headCommit: mergeCommit,
        commits: incoming.length > 0 ? [...mainSandbox.commits, ...incoming] : [...mainSandbox.commits, mergeCommit],
        updatedAt: now,
      }
      yield* self.#store.saveSandbox(updatedMain)

      const mergedCs: Changeset = {
        ...cs,
        status: "merged",
        mergedAt: now,
      }
      yield* self.#store.saveChangeset(mergedCs)

      // Restack direct children onto main now that this changeset has landed
      const allRepoCs = yield* self.#store.listChangesets(repoSlug(cs.repo.org, cs.repo.repo))
      for (const child of allRepoCs) {
        if (child.parentChangesetId === cs.id && child.status === "open") {
          yield* self.#store.saveChangeset({
            ...child,
            baseBranch: cs.repo.defaultBranch,
          })
        }
      }

      return { changeset: mergedCs, mainSandbox: updatedMain }
    })
  }
}
