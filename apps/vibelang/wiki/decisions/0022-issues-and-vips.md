# 0022. GitHub issues, committed tasks, and VIP review changes

Status: browser, Factory and GitHub host implemented; live chat binding held by the documented compiler gap, 2026-11-08. Rulings: VL-4, VL-8 to VL-15, VL-17 to VL-23, VL-29; GH-1, FLOW-3.

## Authority and policy

`smithersai/vibelang` on GitHub owns issues, comments, labels, assignments and the tree. A parent is a GitHub
sub-issue relation, never a Markdown checklist or a separate application tree. App state contains ordered
observations, not an independent issue database. The conversation machine owns the pure projection and commitment
and review transitions. GitHub is read after writes; a refusal, partial listing or unknown write outcome is an error,
never a successful local change. Public reading uses an explicitly blank credential, not an ambient token.

A task is the same GitHub issue with label `vibelang:task` and a nonempty GitHub assignee. An open task is Queued,
`vibelang:running` makes it Running, and a closed task is Done. Uncommit removes the task and running labels and
assignments, preserving the issue's number, body, parent, state and other labels. Only a Maintainer commits or
uncommits. “VibeLang agent” in fixture mode is an explicit assignee; a live deployment must configure its actual
assignable GitHub login. Missing configuration refuses assignment rather than pretending a bot was assigned.

The least roles follow 0019: Viewer reads; New files and comments; Community drafts and proposes a VIP;
Contributor links and splits; Maintainer commits, uncommits, accepts and declines. `issuePolicyAction` maps operations onto 0019’s `Policy.authorize`; `issuePermission` directly calls 0019’s
proved predicate. There is one role ledger. Client controls are hidden below their least role, and the host checks the authenticated role again.
A request cannot supply an actor, role, token or repository. Session resolution and credentials stay on the host.

A write is an explicit person's request, using that person's user access token. There is no App installation token
or autonomous write fallback. No merge operation is implemented or offered to the agent. Accept records a human
review decision; it does not merge the pull request or silently commit work.

## Shared Smithers implementation and flows

The library catalog's GitHub entry is `@smthrs/integrations`. `GitHub.Calls.withToken` is extracted from
`apps/mvp/worker/github/Calls.ts`; that app re-exports it. The client, pagination, issue/comment operations,
sub-issue reads and `Action.once` reconciliation are unchanged shared Smithers code. Missing sub-issue mutations,
assignment updates and fork preparation belong in that package, with tests and docs, not a second app HTTP client.

`vibelang/issues/{read,new,comment,link,split,commit,uncommit,draft,propose,accept,decline}` are `@smthrs/flow` flows.
Factory exposes the same API to Foldkit, CLI and MCP. The host supplies identity and storage. Mock mode runs the same
flows on the memory engine with the designer's fixtures. Workerd runs them on its real SQLite engine. Logs,
spans and counters carry operation and outcome only, never content or credentials. Created issues, comments,
branches, commits and review changes use the SDK's keyed reconciliation; no app retry loop is introduced.

## VIPs

One VIP proposes one language feature. The four steps keep Summary, Example and Prior art before Review. “Draft with
agent” runs Smithers' AgentAction through the durable layer, with VibeLang's skill as context and the existing model
host and token budget. The fixture writer works without backend or model. Drafting changes no repository. The
person can edit the generated draft; Submit VIP is the explicit write.

Submission creates a branch and a fenced commit in the person's fork, under `docs/design/vips/`, then opens that
person's pull request for review and a GitHub issue tracking it. A hidden marker in the issue claims its document and review URL. Classification verifies the exact configured
repository PR URL, matching positive numeric issue/PR authors and that document in the complete native PR file
listing. Removed documents and invalid or missing PRs remain ordinary issues, retaining their marker text.
Incomplete listings and changed PR heads fail closed; a marker alone never establishes a VIP. The VIP's displayed number is the tracking issue's GitHub number. Paths use the operation identity to
avoid concurrent proposal filename collisions. A VIP requires a title, summary, example and prior art; one-feature
semantics are checked by the drafting instruction and human review, not claimed as a syntactic proof.

## Design and departures

The source design is copied verbatim to `wiki/designs/issues/`: index.html, NOTES.md and supporting sources/assets.
The design-doc toolbar is excluded from the app. List, detail, tree, badges, commit picker and four-step form use
the exact Smithers CSS classes and the designer's ix-* extensions. The app remains dark and has a Mock pill.

Where policy or the requested source of truth differs from the design:

- NOTES allows New to propose VIPs and Community to link issues in its role table. Decision 0019 wins:
  Community proposes, Contributor shapes the tree.
- NOTES models a VIP as just an issue. The requested repository-backed proposal wins: the issue links its document
  and review change. A “Draft with agent” action and “Review change” link make those required steps usable.
- The mock design omits child records from its list and supplies fixed counts. The running app derives counts from
  its complete fixture projection, so child issues are included and every filter/search count stays honest.
- The app needs an Issues navigation entry and a maximizable chat pane to reach the supplied screens (VL-17).
  Split and Link reuse the same dialog primitives because the design depicts their buttons but supplies no forms.
- A live assignee is an actual GitHub login. The fixture's display-only agent cannot be silently treated as an
  assignable GitHub account.

No new third-party runtime dependency is added. `@smthrs/integrations` is the already catalogued Smithers package
explicitly required by this lane. The Cloudflare SDK directly declares the monorepo’s existing vibelang-unplugin 0.0.12 test tool, recorded in
0008’s existing tool row as awaiting Will’s VL-5 approval. Native test children load the shipped vibelang/register.

## Verification boundaries

The contracts prove ordered observations, role gates, commitment identity/content/tree preservation, explicit
assignment, uncommit, human review state without task commitment, and document/author admission for VIPs. Executable mutations retain unchanged
contracts and must fail Dafny obligations. Browser and scene suites exercise actual views and commands; workerd
asserts real persisted run receipts and repeated execution identity. The real GitHub suite replays recordings of
`codeplanesmithers/smithers-vibelang-e2e` through smithers.sh's delegation, and records again only with
`VIBE_GITHUB=record` and `GITHUB_TEST_TOKEN` ([0032](0032-record-replay.md)).

The bounded tree walk is proved to terminate and reject invalid issue identities. Preservation of acyclicity is
checked by 500 generated forests and attempted links; it is not claimed as a Dafny theorem.
These proofs do not prove GitHub, OAuth, the model, browser layout or transport liveness. Those boundaries have
behavioral tests. Full-app fuzz, benchmark and coverage evidence belongs to lanes 0015–0018 and must include this
feature; configured coverage thresholds are not evidence of an executed 100% suite.

## Recovery and source observations

Native planned action nodes make a failed operation inspectable and recoverable with the SDK’s `retryFrom`.
GitHub write markers hash the original repository, person, operation, request key and write name, so a recovery
execution adopts the original external write. A changed payload cannot silently replace a journaled request.
A cached receipt still requires today’s least role. A validation error releases the form only when a fresh
execution proves it never entered a potentially mutating operation. Rate-limited 403s retain their retry delay.

The browser retains a request reference in its URL while a live write is unsettled. Explicit Connect GitHub carries
only that validated operation, key and recovery ID through the person/session-bound OAuth state. On return, a read
retrieves the original typed request from that person’s native flow journal and polls its receipt. It displays a
completed receipt without writing; only an explicit Retry resumes unfinished work. An unknown recovery falls back
to its original request. No second outbox or issue store is introduced.
Connecting GitHub for writes is decided in smithers.sh's `apps/mvp/docs/decisions/0165-hosted-site-github-delegation.md`.

Additional source-of-truth departures from the static design: live reviewers come from GitHub reviews, timeline
actors from GitHub events, and dates are the observed calendar dates. They are never invented as Will or a fixed
relative age. The draft document link opens the review’s file diff because its path may not exist on main yet.
On phones, destination links scroll independently of the account controls, preserving keyboard access and menu
visibility. Role changes also feed mock sandbox admission through the shared identity service.

## VibeLang gap

`issues-nested-effect` reproduces VibeLang 0.0.12 dropping a nested effect handler’s runs inside a plain sync callback.
The independent projection review confirms it. Live chat issue bindings are held outside production until Will
authorizes the requested compiler-behavior fix and it lands through the VibeLang merge queue. No app workaround is
used. Browser actions, the real VIP drafting agent, CLI/MCP flows and fixture chat are independent of that shape.
The report names the reproduction and candidate patch. This decision does not claim the held live chat screens work.

The phone issue surface follows 0019’s shared header height, including the taller fixture role picker, so list and VIP controls stay below navigation. Fixture chat retains the accepted post’s person and resolves that person’s current role at execution; changing the role picker never changes queued issue attribution. Person-scoped fixture engines share one project projection and atomic writer.

The designed public Roles matrix is reachable from the Issues header because the design-only screen switcher is excluded. Every cell calls the same 0019 predicate as its control. New cannot propose a VIP; Community cannot link issues. The matrix lists implemented actions: the design’s label-triage and generic-close rows are omitted because 0019 reserves future permission names without claiming implemented features. Its caption states the human-only review and role-grant boundary.

## Two acceptance gates (0027, VL-32)

[0027](0027-acceptance-gates.md) replaces the role-only VIP projection with `approveVip`'s proved maintainer-person
guard and attribution. An agent never accepts a VIP, including with a maintainer role. The live projection requires
a retained human gate receipt as well as GitHub's label. Specification revision/review flows sit beside VIPs and use
this same Factory/flow/host boundary; all four named LGTM results need A- or better on the same revision. Under
0027's 2026-11-09 addenda, new revisions keep all four answers and acceptance; release runs a full panel again. Proposal approval and specification acceptance remain separate; neither commits a task or
merges a change. The fixture includes the previously accepted specification and an earlier reset.


## Stable submission bases

Before the first keyed branch write, a logical submission persists its repository, base branch and commit SHA in
the object's durable storage, under the same execution id as its admission time. Automatic retries and explicit
recovery executions reuse that snapshot, including after an unrelated upstream commit or default-branch change, so
the branch creation, commit precondition and review target keep the same operation under each original write key.
A refused observation persists nothing, and a saved snapshot that no longer decodes refuses as unavailable rather
than choosing a replacement. The wiki host validates the page at the chosen commit before persisting it
([0021](0021-wiki.md#stable-submission-bases)).

`test/issuesDelegated.coverage.test.vibe` and `test/wikiDelegated.coverage.test.vibe` run the real delegation broker
and SQLite engine with an injected faulty GitHub: a failure after branch or commit creation, an upstream advance,
then automatic retry and explicit recovery keep one branch, commit and review per request, with every branch start,
commit fence and review base equal to the original. No dependency is added.

## Package review, 2026-12-28: order, size and receipts

- A write reads its body before it takes its turn, so a slow upload holds nobody up. Reads take no turn at all; each
  has its own 12-second deadline ([0030](0030-read-deadlines-and-object-health.md)).
- Acceptance-gate changes merge into the state stored now, not the state read before GitHub or a reviewer answered.
  Two approvals recorded at once both stay.
- The issue list is one stored value, and Cloudflare refuses a value over 2 MiB. Above 1 MiB, bodies and notes longer
  than 512 bytes move to rows of their own (`worker/IssueText.vibe`), written before the list that names them, and
  come back when it is read.
- Issue and wiki runs settled for a day are removed, as account runs already were. `issues/admitted/*` stays: it
  keeps a repeated create from opening a second issue.
