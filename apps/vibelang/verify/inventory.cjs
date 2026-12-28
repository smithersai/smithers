// Node reads this proof-tool entry directly; VibeLang supplies the original-source ESTree AST.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const app = path.resolve(__dirname, '..');
const decision = path.join(app, 'wiki/decisions/0018-proofs.md');
function scan(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(e =>
    e.isDirectory() ? scan(path.join(folder,e.name)) : e.name.endsWith('.vibe') ? [path.join(folder,e.name)] : []);
}
const shellBoundaries = {
  "worker/Accounts.vibe": "Calls the proved accountsDecision (0018, lane vl-proveall2 worker batch): openOperation (only reading runs without a signed-in person, in the issues and wiki gates; 0018 third-lane batch 43), mayConnect (an agent session never holds or makes a GitHub connection; batch 45), grantActor (a device session grants as an agent, which the role route refuses; review R1 D4), writeOriginAdmitted (writes only from the site; the handoff page's same-site callback post), sameSiteRequest (issue, wiki and role routes), secretsAccepted and originAccepted (configuration), accountRoute (each route by path and method), connectRefused and connectReturn (the Connect query and where it returns), brokerStateAccepted, brokerPendingAccepted, connectConfirmed and callbackAccepted (finishing a sign-in or Connect), unexpired and pruned (session, delegation and pending-row expiry), personId (GitHub ids), grantNeedsAuthority and grantUnchanged, bootstrapGrant, failureAnswer, stepOutcome, and sandboxOriginAdmitted with admittedRole (sandboxPrincipal), signedIn (the signed-out viewer, an empty id, writes no roles and gets no participation grant; batch 48), ownOrigin (only the configured origin; batch 52), and the proved bodyLimit and withinBodyLimit (workerDecision, 0018 third-lane batch 46: a sign-in or role body over 2 KiB is refused); the cookie is the proved presentedSession. Host boundaries: Config reads, URL parsing, cookie signing and verification, the cipher, Schema decoding, storage, clocks, Number.isSafeInteger, the bounded body reads (size, 3-second timeout, Option tags), Semaphores, the journaled Mutation flow, the sequencer's grants and roles, and the GitHub and broker calls.",
  "worker/accountObject.vibe": "Calls the proved ownerRefused and signedInAndAllowed (accountsDecision), mayStart (sandboxPolicy), and gatewayChoice, executionKind, serialized and leaseRunning (sandboxWorkerDecision). Host boundaries: the object namespace and machine calls, the stored owner, the Semaphore gate, the alarm armed before work, the error-tag mapping to Refused or Unavailable, and a policy failure read as not admitted.",
  "worker/ActionIdentity.vibe": "An admitted principal keeps its role, others act as viewers (the proved admittedRole, accountsDecision); the signed-in check and the policy call short-circuit inside Effect and stay in the shell. trustedOf reads ctx.props by typeof (unknown values), never a request body or header. postName (roles.vibe) names the person.",
  "worker/ActionDirectory.vibe": "Calls the proved startConflict, cancelFlow, postFlow, reservedByOther and indexedRun (actionsDecision; postFlow 0018 third-lane batch 48: only a post reserves a reply child; reservedByOther vl-proveall3 batch 55: a child reserved for another post conflicts), matchingFlow and sameRun (actionHostDecision), isReplyChild (actionRunDecision) and the catalog's allowed and registration. Host boundaries: JSON.stringify of the stored and requested runs, the newest-first sort (sort-membership.ts), storage, concurrent reads, the journaled RequestAction and CancelAction flows, the identity-conflict defect test and its log and counter. A run list is one page of an index newest first: the proved recencyOf places a run, listsFlow picks its rows, and runAccess (actionRunDecision) admits a cancel.",
  "worker/ActionsHttp.vibe": "Calls the proved declaredTooLarge, crossOriginWrite, actionsRoute, runIdValid, runRoute, writeStatus, startActor and callerActor (actionsDecision) and the catalog's allowed. Host boundaries: URL parsing and the path split, Number, the bounded body read (MaxBodySize, 3-second timeout, Option tags), Schema decoding and the ActionsApi calls. A run list's cursor is the proved runCursorValid.",
  "worker/sandboxProbeContainer.vibe": "Calls the proved callShape, scriptArgument, erasedWord and recordSlot (sandboxWorkerDecision, 0018 lane vl-proveall2 worker batch): what a recording erases and where each call is kept. Host boundaries: the quoted-word RegExp replace with its callback (outside the RegExp subset), the zero-padded storage key (String of a number and padStart, as verify/bugs/event-key.ts), ContainerRecording, Durable Object storage list and put, and the log.",
  "worker/sandboxProbeFetch.vibe": "Calls the proved probeOwnerShaped, probeAdmitted, leaseMillis, probeOwnerOf, probeRole, probeRoute (the sweep, direct machine and Container recording routes), probeConversationKnown and stillRunning (sandboxWorkerDecision). The direct route's body is a Schema boundary. Host boundaries: the token digest comparison, Number of the 13 deadline digits and of the lease command, clocks, URL parsing, the owner split at \"/\", the sweep's account and machine calls (it stops a generation it read running), and JSON responses.",
  "worker/SandboxHttp.vibe": "Calls the proved sandboxVerb, sandboxWrite and refusalStatus (sandboxWorkerDecision) and validBodyLength (protocolDecision). Host boundaries: the route RegExp's captures (exec is outside the RegExp subset), Number.isSafeInteger, the body read, Schema decoding, the empty snapshot's month (sandboxMeter) and the gateway calls.",
  "worker/Sandboxes.vibe": "Wiring: SQLite statements and JSON codecs for the ledger and receipts, the alarm set or cleared by whether a time is given, and the flow chosen by the operation kind (SandboxStart, Stop, Command or Meter). The sandbox decisions are proved in sandboxDecision, sandboxHost's callees and sandboxWorkerDecision; no SQLite atomicity or engine proof is claimed.",
  "worker/SandboxAccounts.vibe": "Alchemy bindings: the account object over its machine namespace, and the gateway, which is the signed-out gateway when no image is configured (an Option tag). The decisions are proved in accountObject's callees.",
  "worker/sandboxBenchmark.vibe": "Calls the proved benchmarkPath and benchmarkAnswer (sandboxWorkerDecision, 0018 lane vl-proveall3): only the coverage path reaches the test-stage export; no owner is forbidden before the method is read; only a POST reads the counters. Host boundaries: URL parsing, the identity call, the two objects' counter calls and the JSON responses.",
  "worker/SubmissionBase.vibe": "Calls the proved submissionStep (workerDecision, 0018 lane vl-proveall3): with no storage the source is observed each time; a stored base is decoded and never observed again; otherwise it is observed, then recorded. Host boundaries: the storage read and write and Schema decoding; Effect sequencing keeps a failed observation from recording anything (submissionBase.test.vibe).",
  "worker/ReplyAccounting.vibe": "Calls the proved receiptReported, settledReported, cleanupStep and driveRewakes (workerDecision, 0018 lane vl-proveall3): only a model reply's receipt waits for usage; settlement closes a receipt as reported when its usage was reported or its admission never answered; a live settlement flow's outcome is returned, a settled or forgotten one re-arms the main alarm and only a forgotten one goes on; a settled main drive re-arms the alarm. Host boundaries: receipt keys and the cleanup key prefix, storage reads, writes, deletes and alarms, Schema decoding, Effect.uninterruptible and the ExecutionObject and Interpreter calls; the settlement start's presence tests (a stored intent, the platform's terminal marker, a non-empty receipt list) narrow types (replyAccounting.test.vibe).",
  "worker/SandboxProbe.vibe": "Alchemy bindings of the probe Worker over sandboxProbeFetch (its decisions are proved in sandboxWorkerDecision) and the clamped machine namespace; nothing to decide.",
  "worker/SandboxMachine.vibe": "Alchemy binding of machineObject; nothing to decide.",
  "worker/benchmarkCounters.vibe": "The sandbox binding classes' test-stage counter export: the object's own members plus the instrumenter's global counters, read by sandboxCounters (a host boundary, bench/sandbox-counters.ts); nothing to decide.",
  "worker/SandboxTools.vibe": "The agent's sandbox tools forward to Factory's durable flows with the server-bound conversation; an operation id is a digest of the call's identity (JSON and the digest are host boundaries). Admission is decided by Factory and the proved sandbox policy, not here.",
  "worker/WikiTools.vibe": "Calls the proved draftablePage (draftDecision); page membership is a native some over the index. Opening a page or the docs delegates to the proved tour flows; the draft key is a SHA-256 digest (host boundary).",
  "worker/WikiDraft.vibe": "Calls the proved agentFailure, draftKept and usageReported (draftDecision); admission and settlement run the proved budget kernel (budgetDecision) through Spend. Host boundaries: the AgentAction run and its model, Schema decoding, the native trim, the meter's ledger-unavailable flag, the journaled admit and spend Actions, metrics and the prompt JSON.",
  "worker/VipDraft.vibe": "Calls the proved agentFailure and usageReported (draftDecision); admission and settlement run the proved budget kernel (budgetDecision) through Spend. Host boundaries: the AgentAction run and its model, Schema decoding, the meter's ledger-unavailable flag, the journaled admit and spend Actions, metrics and the prompt JSON.",
  "worker/SpecificationReviewers.vibe": "Calls the proved agentFailure and usageReported (draftDecision); admission and settlement run the proved budget kernel (budgetDecision) through Spend, and acceptance is the proved specificationAccepted (conversation.vibe). Host boundaries: the four Config model records and HostModel construction, the AgentAction run, Schema decoding, the meter's ledger-unavailable flag, the journaled admit and spend Actions, metrics and the prompt JSON.",
  "worker/ObjectStartup.vibe": "Calls the proved startupAfter, stepEnd, retriesStartup, memberOf and startupErrorType (workerDecision). Host boundaries: Deferred, Semaphore, the forked initializer and its observer, the 5-second deadlines, Proxy property access, metrics, logs and spans. No proof that a start-up settles exactly once is claimed; objectStartup.test exercises interruption and retry.",
  "worker/ObjectStorage.vibe": "Calls the proved recordsOwner (workerDecision). Not proved: eventKey's zero padding, so that keys sort as events do, because LemmaScript reads neither String of a number nor padStart (verify/bugs/event-key.ts); storage order and the typeof read of a stored number are host boundaries.",
  "worker/PublicReads.vibe": "Config reads and the cached GitHub client: a storage failure reads as a miss. The cache, ETags and smithers.sh's App are @smthrs/integrations boundaries; nothing to decide here beyond whether a site key is configured (an Option tag).",
  "worker/HistoryActions.vibe": "Wiring: the flow chosen by the invocation's kind for intent and poll, the SDK execution host, its alarms and receipts. Who may act is the proved flowMachine (src/history/flows.vibe); a refused start answers \"busy\". No engine proof is claimed.",
  "worker/HistoryTools.vibe": "The agent's history tools forward to the history flows with an operation id from the call (SandboxTools.operation); the History object decides who may act through the proved flowMachine. Nothing to decide here.",
  "worker/Api.vibe": "Alchemy bindings: the lazily loaded runtime, the objects and the Worker's props and Config reads; nothing to decide.",
  "worker/GitHubDelegate.vibe": "Wiring: GitHub acts as the person exactly when a connection and the delegation service are both present (two Option tags TypeScript must see to narrow), else signed out through the cached public client or anonymous HTTP. refusalOf reads a tag and a reason from an unknown error. No proof is claimed.",
  "worker/VisitorLimit.vibe": "Calls the proved windowOver and visitorAdmitted (workerDecision). Not proved: the Map of attempts and the clock its caller passes; accountsRoutes.coverage tests them.",
  "worker/IssueText.vibe": "Calls the proved spillsTexts (workerDecision). Host boundaries: JSON size, and the content-addressed text values it shares with the wiki (encodeWikiText, decodeWikiText); issuesBoundary.coverage tests a round trip over real storage.",
  "worker/ObjectOrder.vibe": "Wiring: Effect's Semaphore with one permit. Nothing to decide.",
  "worker/TurnAuthors.vibe": "Calls the proved turnHeard (sequenceDecision) and the policy's rank. Host boundaries: stored post owners and the account object's roles; a missing owner, an unreadable role and anyone past the MAX_TURNS people who posted last count as a viewer, the least role.",
  "worker/runEvents.vibe": "Calls the proved runAccess through ActionRuns.showsResult. Host boundaries: URL parsing, Schema decoding and Effect's conversion of a new request; a request without the internal path or with undecodable parameters reads as a guest.",
  "worker/index.vibe": "Calls the proved siteRoute, assetPath and assetFallback (workerDecision) and wikiPath; the asset binding, the service binding and the Content-Type read are host boundaries. guarded adds fixed response headers.",
  "worker/AgentModel.vibe": "Config reads and HostModel construction; a failure becomes the planner's reason. Nothing to decide.",
  'scripts/wiki.vibe': 'Calls wikiBuildDecision through wikiPage for page ids, numbered decisions, headings, field values, first dates, ruling order and ASCII status words (0018 third-lane batch 28). Native FileSystem/Path I/O, file sorting, Set uniqueness, Markdown/HTML conversion and JSON output remain host boundaries.',
  'src/core/wikiPage.vibe': 'Composes the proved wikiBuildDecision scans for each wiki field and suite state (0018 third-lane batch 28). Native Set removes duplicate rulings in insertion order; trim and the field-object composition are tested against the replaced native expressions, not proved end to end.',
  'worker/machineObject.vibe': 'Calls machineDecision for exact generation/start/running guards, setup success (setupSucceeded, 0018 third-lane batch 48), receipt replay/text, lease boundary and duration, snapshot restoration, checkpoint success/failure frame, stop phase, bounded floor-cell timeout and exact output markers. Native safe-integer checks and clocks, SQLite command fencing, storage-before-destroy, locking, container execution and snapshot capture remain tested host boundaries. No end-to-end once-only execution or numeric floating-point proof is claimed.',

  'src/core/roles.vibe': 'Post author formatting delegates to the proved identityDecision; role grants delegate to the existing proved policy. The session schema (a viewer, or a signed-in person with a non-empty id and the ledger) is a Schema boundary. Session signature/expiry checks and Effect service execution remain host/library boundaries.',
  'src/surfaces/session.vibe': 'A pending device flow expires by the proved pendingExpired (signinDecision, 0018 third-lane batch 54). Private atomic settings and credential-origin decoding are OS/FileSystem/Schema boundaries, exercised over real files and a faulty permissions service. No proof of filesystem permissions, atomic rename or JSON decoding is claimed.',
  'src/surfaces/signin.vibe': 'Calls the proved signinDecision (0018 third-lane batch 49): factoryOriginAccepted (https, or http on this machine), storedSessionUsable, agentSessionConfirmed and pendingResumes (what a login reuses), pollDue and pollInterval (GitHub\'s interval), answerRefused, refusalOf and refusalMessage (the person\'s answer), offersCode, signInAnswered (each call\'s status) and revokesRemote. Its other branches dispatch on a status or mode union (verify/shell-branches.tsv). GitHub\'s device flow, clocks, HTTP, private settings and the journaled Actions are host boundaries.',
  'src/surfaces/sessionFlow.vibe': 'Delegates mutations and polling/waits to the existing native SQLite flow host, Action, Poll and Sleep; bounded outcome-only observations and SDK execution remain host/library boundaries.',

  'src/web/historyApp.vibe': 'Calls proved role thresholds, live role reset and signed role, open-epic membership and plan fields (flowMachine), and historyDecision for response guards, one outline read at a time, the page merge, read offsets, hash reads and the exact scalar frame of every arm. Host boundaries: the Foldkit message match and the spread of each frame over the model, the hash regexps (regexp.ts), Schema decoding and command execution.',
  'src/history/LiveMythical.vibe': 'Calls proved accepted/refused/unavailable HTTP outcome mapping. Native HTTP/SSE and JSON/Schema codecs remain boundaries.',

  'worker/Reply.vibe': 'Threads the proved Reply start/compose/settle model through actual Actions and calls the proved complete event router/completion choices; invalid telemetry retains prior valid spend and cannot publish success. Native SDK payload projection and effect orchestration remain unproved; native safe-integer observations, AgentAction internal event replay, DoneText/provider decoding and date/prompt formatting remain host boundaries.',
  'worker/Objects.vibe': 'The live dispatcher uses the proved scan/attempt/done transition; only a successful engine start writes a mark. Intent/storage codecs, engine execution, alarms and runtime composition remain host boundaries.',
  'src/web/actionView.vibe': 'Renders the proved actionViewDecision choices: flow and step names (actionTitle, entryTitle), run status, badge, dot and step classes, whole-second clocks (runSeconds, elapsedSeconds), the actor label, the trace step (selectedStepIndex) and the pane chrome (actionPane: back link, bar, Run/Re-run/Cancel, body, input and layout, with permittedAction). Host boundaries: Foldkit Html construction and event wiring, list order as given, and the slash option whose index equals the highlight that the proved slashHighlight keeps.',
  'src/web/sandboxView.vibe': 'Renders the proved sandboxPaneView (open, starting, status, role gate, Stop and Start availability, the failed operation and its Retry), minutesTone and roleName, with the proved mayStart. Host boundaries: Foldkit Html construction and event wiring, icon paths chosen by the maximize flag, the progress width (native real division), locale number formatting and the order of ALLOWANCES.',
  'src/web/roleView.vibe': 'Renders the proved accountViewDecision choices: roleName, roleBadge, identityTools (mode switch, Visit as, Sign in, account menu, Sign in label), menuKeyMoves, peopleShown, peopleToggleLabel, canChangeRole, roleOptionDisabled, avatarLane and roleDialog (verb by roleRank, consequence, open state, Retry, toast). Host boundaries: Foldkit Html construction, focus moves and event wiring, the member lookup by id, the assignable role list, and the avatar letter (Unicode casing, unicode-case.ts).',
  'src/web/wikiView.vibe': 'Renders the proved wikiViewDecision choices: the page a pane names (wikiPanePath), the list filter and order (wikiListed, wikiRank), wikiEditable over the proved wikiPermission, the bar (wikiBar), the editor error action and submit label, the content state, the status badge and the embedded-or-observed source (wikiUsesEmbedded). Host boundaries: Foldkit Html construction and event wiring, the case-insensitive title match (Unicode casing, unicode-case.ts), the decision list order (localeCompare), the decision number slice, and Markdown rendering (markdown.vibe).',
  'src/web/entry.vibe': 'Routes by the proved historyPath (startupDecision). Reading the window location, Effect layers and Foldkit Runtime.embed remain host boundaries.',
  'src/web/historyBackend.vibe': 'Chooses the mode with the proved historyMode (startupDecision: live only without a forced mock and with a live health answer). The health request and its 3-second timeout, the mock module download, layer building, the fiber join and each delegated Mythical operation are Effect host boundaries with nothing to decide.',
  'src/web/media.vibe': 'Records a media outcome as a metric, a log line and a span; it decides nothing and carries no paths or text.',
  'src/web/styles.vibe': 'Joins the theme, component and app stylesheets; it decides nothing. A theme lookup failure is an Effect failure.',
  'src/web/historyView.vibe': 'Renders the proved historyViewDecision choices: the document title, which body (historyBody), the list toolbar and groups (historyList over the proved clipQuery), Show more, the toggle keys, each row (commitRow), the commit controls (commitControls), the timeline (timelineAt, stepStatus, stepMarker, timelineActions), the note form (noteSection, blankOrBusy) and the Plan work dialog (planDialog); role checks are the proved thresholds behind `allowed`, badges the proved historyBadge, refusals the proved historyRefusal. Host boundaries: Foldkit Html construction and event wiring, the commit-hash regexp (regexp.ts), the epic and commit lookups by id, the failure banner showing a set error, and the mode switch hidden while the mode is pending.',
  'src/web/view.vibe': 'Renders the proved viewDecision choices: documentTitle, mainSurface, chatLayout (panes over or inline, inert chat, empty state, Actions inline), showsWiki, wikiAfterEntry, latestShown, tourAnnouncement, progressClass, docsAddress, ownPost (positiveDecimal replaces the serial regexp), promptKey, entryDisplay, statusLabel, canSend, failureOf, postFailure, showMedia and mediaDecision. Host boundaries: Foldkit Html construction and event wiring, the issue-link regexp in an agent entry and the first six words of a tour subtitle (regexp.ts), the open-issue count, media source lookup, the spotlight box default, and tour button labels chosen by the paused and sound flags.',
  'src/web/issuesView.vibe': 'Renders the proved issuesViewDecision choices: issueIcon, vipBadge, labelShown, ageText (compactAge and digits replace the age regexp), childrenWord, issueLinkText, issuesTitle, issuesScreen, connectionControl, retryAction (one Retry rule for the list, page, form and dialog), kindIncludes, kindKey, rowFocus, listBody, emptyTitle, openedWord, detailActions over the proved issuePermission, eventIcon, commentKey, issueForm, stepDone, dialogTitle, dialogSubmit, assigneeName, cellText, revisionDisabled and specEventName; the failure action is the proved wikiErrorAction and role names the proved roleName. Host boundaries: Foldkit Html construction and event wiring, the issue-reference and label-event regexps (regexp.ts), the search match (Unicode casing, unicode-case.ts), lookups and counts by issue number, the stale time (Date formatting), avatar letters and the default assignee list.',
  'src/web/theatre.vibe': 'Calls the proved selector, speech action, audio identity, outcome, focus-index and spotlight-box policies. DOM geometry reads, native number subtraction in the box size, speech APIs, persisted JSON decoding and host execution remain boundaries.',
  "src/history/Sequencer.vibe": "Calls the proved history machine, rank validation, capacity guard and foldTarget, the proved Fold refusals before planning (mythical foldRefusal, vl-proveall3 batch 55: empty, too-long, duplicate, in decide's order), the proved stackDecision plan step, pair-safe fold title and first epic by title, and the followDecision replay cut. Decodes storage/replay/follow/bootstrap with redacted errors. `trailerOf` calls the proved trailerName (paragraphs, the trailer paragraph and its first `Mythical:` name; 0018 third-lane batches 24 and 25); splitting the message into lines and trimming each line end, locking, store-before-publish and PubSub delivery remain runtime boundaries.",
  'src/history/export.vibe': 'Calls the proved exportDecision for the tree source of every mythical commit (last fold or empty reservation), the prefix a new export keeps, the three-ref compare-and-swap and its outcome; and (0018 third-lane batch 50) each commit\'s parents and tree origin, the check\'s per-commit verdict, header and chain end, writing only changed objects, the rewrite mark and pacing; and (vl-coverage-core session 11) which loop items give the page a turn; and (batch 68) which entries name a known tree, which trees the plan waits for and the check that every manifest commit has its note. Git object hashing and I/O, the compare-and-swap itself and tree equality are read through @smthrs/jj Repository; manifest JSON, notes text and the stack order sort remain tested boundaries (0020).',
  'worker/HistoryExport.vibe': 'Setting parse (a regexp, regexp.ts) and GitHub client construction; GitHub.GitDatabase answers the Repository service. Tested over a recording of real GitHub and fuzzed; no proof (0020).',
  'src/history/schemas.vibe': 'Rank bounds call proved validRank/validRanks; Schema safe-integer and JSON decoding remain runtime boundaries (unsafe-integer.ts, json-codec.ts).',
  'worker/HistoryObject.vibe': 'Uses the redacted validated history decoder before replay; chunking, JSON serialization and durable flow execution remain unproved.',
  'src/web/main.vibe': 'Calls proved six-field surface/tour projections, pane/media/response guards, scroll/focus policies and conversation transitions. Full Model composition, account/People transitions, numeric counter domains, retry selection and command execution remain unproved.',
  'src/web/viewport.vibe': 'Calls the proved pause, scroll, follow, key, page-scroll distance, active, scrollable and touch steps in screenDecision. Host boundaries: DOM reads and writes and the touch lookup by identifier.',
  'src/core/mockReplies.vibe': 'First matching script is proved in mockDecision; Unicode casing and slicing chunks remain unproved (unicode-case.ts, slice-clamp reproduction).',
  'src/core/wire.vibe': 'Paths and schemas; the conversation path calls the proved validConversationLength (clientProtocolDecision: 1 to MAX_CONVERSATION units; vl-proveall3 batch 55), then native encodeURIComponent, which throws on a lone surrogate (uri-codec.ts).',
  'src/core/routes.vibe': 'Length and method/subroute admission are proved in protocolDecision; URI codecs remain unproved (uri-codec.ts).',
  'src/core/LiveFactory.vibe': 'HTTP outcome choice is proved in clientProtocolDecision; HTTP/SSE and Schema codecs remain runtime boundaries (json-codec.ts).',
  'src/core/LiveRead.vibe': 'HTTP outcome choice is proved in clientProtocolDecision; HTTP/SSE and Schema codecs remain runtime boundaries (json-codec.ts).',
  "src/surfaces/commands.vibe": "Conversation/cursor admission calls proved protocolDecision; commandDecision proves reply accumulation, outcome/error mapping and every argument decision: plan kind and target, history reads, unknown epic, page total, issue detail and resume fields, write refusal text, wiki default page, run-wait settlement and action failure text. Schema decoding, stream execution, id generation, the key-sanitizing regexp and output formatting remain boundaries.",
  'src/surfaces/backend.vibe': 'Host choice calls proved prefersMock/liveHealth policies; URL normalization and layer execution remain unproved.',
  'src/web/startup.vibe': 'Calls proved startupDecision choices for preference, authoritative role list and saved tutorial controls. URL parsing, storage effects, storage-denial fallback, resource loading and Foldkit startup remain host boundaries.',
  'src/web/historyStartup.vibe': 'Calls proved startupDecision preference and authoritative role-list/default choices; live, the session read and the grants followed through Accounts (0019) carry the role the proved signedRole applies. Storage, URL parsing, HTTP, resource loading and Foldkit execution remain host boundaries.',
  'src/web/modeSwitch.vibe': 'Calls the proved opposite-mode, mode name and label choices; HtmlBuilder rendering and native navigation remain host boundaries.',
  'src/web/backend.vibe': 'Health choice calls proved liveHealth; deadlines, cancellation and layer loading remain runtime behavior.',
  'worker/Http.vibe': 'Body-length admission uses protocolDecision, and a tour control\u2019s 1,024-unit text and a post\u2019s 64-unit name the proved bodyLimit and withinBodyLimit (workerDecision, 0018 third-lane batches 46 and 52); URI/JSON/Schema decoding, SSE framing and HTTP execution remain runtime boundaries.',
  'worker/Budget.vibe': 'Admission and settlement run the proved reserve/settle kernel inside the semaphore, so concurrent admissions cannot pass the limit; each runs only when the proved reserveAdmissible or settleAdmissible, exactly the kernel\'s precondition, holds (0018 third-lane batch 42). The proved writesReservation (a reservation is written once), admitOutcome (the outcome label) and usableCount (a reported count is charged only when it rounds to a nonnegative safe integer) decide the rest (batch 47). The semaphore itself, ledger I/O and finite-round normalization are runtime boundaries (finite-round.ts); the workerd suite exercises twenty concurrent admissions.',
  'worker/CallBudget.vibe': 'Runtime provider boundary: each physical invocation reserves independently; durable receipts reconcile usable final usage or the ceiling, including reissues and UTC rollover. SDK replay, UUIDs, Date, receipt codecs and RPC remain runtime boundaries. Behavioral regressions and adapter mutations cover these connections; the integer bound is proved in budgetDecision.vibe, and a call\'s usable ceiling (a positive safe maxTokens whose sum with the input allowance is safe) by callCeilingUsable (0018 third-lane batch 47).',
  'src/core/sandboxMeter.vibe': 'Each interval\'s accrual and month rollover is the proved meterStep (sandboxDecision.vibe); its domain guards are the proved meterCount, addsSafely and dateMilliseconds (0018 third-lane batch 54). UTC month boundaries (Date.UTC), bucket storage and the interval loop\'s termination remain host boundaries.',
  'src/core/flows.vibe': 'Tour threads active/ready/one-speaker/terminal state; terminal-event and reading-time policies call flowDecision; unanswered source order and conversation guards call conversation. Private visit/hold counters use proved exact BigInt increments; first-visit, paused-wait, requested seek and reading-clock step choices are proved. Full optional restored-cursor composition, Flow execution, word tokenization, docs regexp and reply-id slice remain unproved.',
  "worker/Sequencer.vibe": "Calls proved conversation/append/start decisions, retained-log replay, ordered model-context selection, the proved sequencerDecision attempt, restart count, finish plan (the reply ends as exactly the model text), settle step, tour speech and entry lookup, and the followDecision replay cut. Stored events are decoded before replay. Locking, log writes before publish, PubSub delivery, event ids from numbers and the read snapshot Set (readonly-set.ts) remain runtime boundaries. The posts a reply hears come from TurnAuthors (the proved turnHeard).",
  'src/history/flows.vibe': 'Who may act and the order of authorize and record steps run the proved flowMachine.vibe (authorize, canRecord, record); the sequencer decides through mythical.vibe. Engine execution, journaling, metrics and logs remain runtime boundaries (0020).',
  'src/history/exportGuard.vibe': 'Calls the proved writable (workerExportDecision: only the three names, never main or the vibe branch) on every ref a transaction updates; an empty refusal list forwards the transaction. The filter, the log, the counter and the Repository error are host boundaries (0020).',
  'worker/storedHistory.vibe': 'Rank bounds call proved validRank/validRanks (the History schema, schemas.vibe); Schema safe-integer and JSON decoding remain runtime boundaries (unsafe-integer.ts, json-codec.ts).',
  'src/history/publish.vibe': 'The publisher round folds through flows.vibe (the sequencer decides through mythical.vibe) and exports through the proved exportDecision (tree source, kept prefix, the three-ref compare-and-swap and its outcome, same refs). Batch sizes, the retry policy, the durable pause, Git object I/O, engine execution, journaling, metrics and logs remain runtime boundaries (0020).',
  'src/history/roles.vibe': 'may, leastRole, peopleOnly and standing are proved in flowMachine.vibe; this module re-exports them and builds the role tables from them (0020).',
};
const boundaries = {
  "src/surfaces/processDecision.vibe": "Proved which commands need a session, what a failed command line does (help succeeds, rendered errors stay silent, others print), the exit status and how the MCP server reports its end (0018 third-lane batch 35).",
  "src/history/toolDecision.vibe": "Proved a failed history write's refusal (its own, else unavailable) and a tool call's counted outcome (0018 third-lane batch 35).",
  "scripts/scriptDecision.vibe": "Proved the agent-context script's step (write, current or stale) and when the fuzz preflight fails (0018 third-lane batch 35).",
  "src/core/toolRefusalDecision.vibe": "Proved which field of each product error carries its refusal and exactly which codes cross to the agent (/^[a-z][a-z0-9_-]{0,39}$/) (0018 third-lane batch 34).",
  "src/history/bucketDecision.vibe": "Proved the parents-first check, main's first-parent line, each commit's owner (the oldest main commit that reaches it off main: exact, by closure and a witness link) and the bucket order (by owner, then commit, every owned commit placed once), in one linear sweep (0018 third-lane batch 36).",
  "src/core/wikiLinkDecision.vibe": "Proved which hrefs stay as written, a page's folder (the last slash), each segment's exact fold (an empty or dot segment drops, a parent segment removes the previous one unless that is a parent, anything else is appended), the whole path as exactly those folds in order, and its invariants (no empty or dot segment survives, and a parent segment follows only another), the page a target names (itself, else its index), which links stay in the wiki and the section suffix (0018 third-lane batch 34).",
  "src/core/liveAnswerDecision.vibe": "Proved the live clients' status reads: any 2xx for actions, exactly 200 for the issues, wiki and event-stream clients, and the accounts client's refusal (403), answer (200, or 204 for a write) and outage (0018 third-lane batch 33).",
  "src/core/sandboxHostDecision.vibe": "Proved the sandbox host's admitted operation ids and conversations (exactly /^[a-zA-Z0-9._/-]{1,160}$/ and /^[a-zA-Z0-9._-]{1,120}$/), the forbidden caller, replay conflict and answer, the fresh-request refusal order, the next generation, the pending-operation recovery, completion step, refusal and receipt kind, the alarm kind, safe-integer room, the lease share (rounded up), command settlement and its transcript tail, a refused receipt's cause and a failure's content-free cause (0018 third-lane batch 32).",
  "src/core/issueHostDecision.vibe": "Proved request-key admission (exactly /^[A-Za-z0-9-]{1,100}$/), GitHub failure classification and retry codes, the HTTP status of every refusal, the unwritten mark (a first execution refused before any write), task and VIP reading, the receipt-gated Accepted projection, the advancing revision, resumable operations and resume status, the agent's choice label both ways, timeline event text, the pull request that backs a VIP (vipDocumentMatches) a partly written human review's remaining writes (reviewActions), and the wiki edit's unwritten mark and each wiki refusal's HTTP status (wikiUnwritten, wikiRefusalStatus) (0018 third-lane batch 6, batch 9); batch 55 (vl-proveall3): a write with no request key is sign-in (writeKeyMissing), the agent's login sorts first among assignee choices (agentFirst), a split links only when GitHub has not (splitLinkNeeded), a link writes only a changed parent (parentChanges), a wiki draft's blank ask is empty before a missing writer (wikiDraftRefusal), the pinned page must equal the reviewed base (pinnedConflict), and a retained draft is deleted only when it holds the proposed text (draftProposed).",
  "src/core/mockFactoryDecision.vibe": "Proved the scripted agent's exact reply precedence, the draft outcome, actor journal keys (injective over id and kind), the restored id counter, the replay cursor and the live tail (0018 third-lane batch 8); the mock accounts' self-grant rule and fixture logins (batch 10); the retained journal events a restored room keeps, each numbered one past the last (vl-coverage-core).",
  "src/core/wikiPageDecision.vibe": "Proved first page by id, the editable rule, the designs alias, page links, the longest named id (earliest among ties), the first id with a prefix, the agent's request precedence, and the fixture repository's verdict and review numbers (0018 third-lane batch 9), and an empty wiki path as the index (batch 68).",
  "src/core/actionRunDecision.vibe": "Proved the reply child id and test, which runs a start runs, the settled state and result, and when a start, a history action and a tour settle (0018 third-lane batch 11).",
  "src/core/sandboxMockDecision.vibe": "Proved the mock device's command precedence and the current lease (0018 third-lane batch 12).",
  "src/web/modelWrite.vibe": "Proved the Model after an account, actions, Escape, tour start, tour end, sandbox action, sandbox answer and sandbox failure step: exactly the step's state written over the Schema Model, every other field unchanged; Escape writes the issues screen only when the Model has one; every issue, wiki-editor, sandbox-answer and applied-event arm writes through one of them (0018, Schema Model translation and batches 41 to 52).",
  "src/web/screenRead.vibe": "Proved the seven screens update's decisions read from the Model (account, Escape, actions, run selection, stream, sandbox, sandbox result: exactly the named fields with their defaults) and the wiki draft and request both ways (0018, batch 40).",
  "src/web/viewStateDecision.vibe": "Proved which state the views show (0018 Decisions in views, batch 58): the same history read, a failed read of what the page shows (outline, shown commit, an epic, the current nonblank search), the failed history page, the issues connection, list membership, the list error banner, the Tree card, the dialog body, Back, Enter keys, unnamed assignee choices, an action with no runs, Reconnect for lost runs and a failed stream, an agent entry's issue card and the current Wiki link.",
  "src/web/viewLabelDecision.vibe": "Proved what the views' labels and counts say (0018 Decisions in views, batch 59): a refused action's words per flow, a bootstrap note's missing author, the signed-in person's row, a role with no minutes, the tour's Play or Pause and Sound buttons, You on a person's own post, which issues count as open or in a state, the state words and filters, an issue card's badge, a blank card link, an issue row's meta, No one, the agent mark and the issue form's labels.",
  "src/web/mainFactsDecision.vibe": "Proved the facts main.vibe decided inline (0018 Decisions in views, batch 60): a restored detail screen loading its card, a late tour start, a mode/ slash pick, Retry with no waiting post, a failed tour end resuming at a real stop, what a submitted draft says, an action's input kind, which runs tick the clock, which links open in place, wiki locations, when the sandbox reads and repeats, issue prefetch, the tour keys, the sandbox minutes notice, the resume mark for live issue writes and an issue failure's words.",
  "worker/actorDecision.vibe": "Proved who acts and what a host admits (0018 Decisions in views, batch 63): no principal acts as a viewer person, an unstated kind is a person, execution keys (both hosts: public for no principal or an empty id, batch 67), a sandbox probe authorized only with a configured token and a matching header, the actions command list, and a wiki review that is the signed-in actor's own and changes exactly the page's one file.",
  "worker/hostFactsDecision.vibe": "Proved what the worker counted and settled (0018 Decisions in views, batch 64): a model call's tokens (the provider's total, else input and output, each 0 when unreported), a reply's spend reporting usage only when valid and not failed, a call's usable tokens, a clean reply finish, a blank issue part and the site paths the wiki owns.",
  "src/web/viewGateDecision.vibe": "Proved gating and enablement the views decided inline (0018 Decisions in views, batch 57): the mode switch once the mode is known, a grant only to the signed-in person, no assignable viewer, New issue or Propose by kind, connection and permission, the issue and wiki editor locks, the tour Back on its first stop, the driven docs pane, the Sandboxes pane controls (no answer acts for a viewer), an account change and an open issues dialog.",
  "src/web/armDecision.vibe": "Proved People-list wait (only a People retry's wait ends), failed media appended after every earlier one and then hidden, and Chat's minimize with focus exactly when the splash shrinks (0018 fourth-lane batch 1).",
  "src/web/wikiEditorDecision.vibe": "Proved editor opening plan and the fresh editor, Cancel only without a waiting submission, exact first and repeated submissions (key kept, new recovery key), the saved page listed once and last, review links (0018 fourth-lane batch 1), and the starting source: the first observed copy, else the embedded one (batch 2).",
  "src/history/areaDecision.vibe": "Proved first area naming a scope and the scope a commit title names: the conventional and bare-prefix patterns by LemmaScript’s proved RegExp test, the first scope and the type by proved index walks and their loop forms (0018 third-lane batches 4 and 25).",
  "src/history/seedDecision.vibe": "Proved which queue entries count, exact join precedence (regenerated docs, revert, landed entry, new), the last sentence end that fits and the note cut (else a short first sentence, else dropped), the evidence paragraph step (a line wraps only onto an open paragraph) and how a fold reads back a stored title (0018 third-lane batch 4).",
  "src/actions/catalogDecision.vibe": "Proved exact least role (tours public; approve and fold maintainer; else contributor) and input kind for each flow tag (0018 third-lane batch 3).",
  "src/core/tourDecision.vibe": "Proved running tour, reply id and stop index (0018 third-lane batch 2).",
  "src/core/docsTool.vibe": "The docs tool's shell, moved from flows.vibe: the proved docs-path admission (docsDecision docsPath) picks the page; the pane write is the Tours service and Flow execution remains unproved.",
  "src/core/docsDecision.vibe": "Proved exact docs-path admission (no scheme, host, query, dot segment or //), moved from tourDecision with its contracts (0018 third-lane batch 2).",
  "src/core/flowPolicyDecision.vibe": "Proved which issue and wiki operations are sealed (read, draft) or irreversible and keyed, that the agent is never offered a VIP accept or decline or a wiki save or proposal, that a device sign-in is refused a VIP accept and decline (agentRefused, on both issue hosts), and that only a read has a deadline (0018 third-lane batch 18).",
  "src/core/specificationDecision.vibe": "Proved specification request refusal precedence (missing key or stale revision is review; then blank text or an exhausted counter, or a review with no reviewer or no specification, is invalid), that a review answer counts only for the current revision with a verdict and a link, and the scripted grade (0018 third-lane batch 20).",
  "src/history/wireDecision.vibe": "Proved ASCII digit units, 1 to 9 digit runs, the epic and commit id after its prefix (the replaced patterns), page-kind precedence, the five write paths and the route kind by method (0018 third-lane batch 17).",
  "src/core/issueFixtureDecision.vibe": "Proved first matching issue, refusal precedence, draft defaults, participation, engine error reason and the fixture GitHub id (0018 third-lane batch 16).",
  "src/history/pageDecision.vibe": "Proved page start, exact page count (none past the end, at most a page) and the pair-safe search clip (0018 third-lane batch 2); exact per-key totals over a Map (a key never seen is absent and totals 0), the stack order (epic then rank, or rank alone if an epic is absent), the open filter and the search predicate (batch 7).",
  "src/core/sequencerDecision.vibe": "Proved exact restart count by recursive prefix measure, model attempt, restarts needed, first-match entry index, finish plan whose restart/append reproduces exactly the model text, idempotent settle step, tour speech separator and tour settlement (0018 third-lane batch 1).",
  "src/core/followDecision.vibe": "Proved replay cut (the later of cursor and last replayed number) and strict freshness, used by both sequencers so a live event at or below the replay is never sent twice (0018 third-lane batch 1).",
  "src/history/stackDecision.vibe": "Proved exact plan step precedence (amend, empty, too-long, insert, open-epic, append), UTF-16 surrogate predicates, the pair-safe cut, the fold title (unchanged when it fits, else cut between characters with \"\u2026\" within the limit) and the first epic by title (0018 third-lane batch 1).",
  'src/core/identityDecision.vibe': 'Proved exact unsigned guest, authenticated person and authenticated agent post labels. Signature verification and session persistence supplying the fields remain host/library boundaries (0028).',

  'src/web/modelDecision.vibe': 'Web update decisions: account failure text and retry routing, sign-in and role gates, people pane sizing, account-change and grant detection, stale-response fences for actions, issues and wiki, monotone actions clock, bounded slash highlight, sandbox minute notices and the running transition; proved (0018 batch 21).',
  'worker/replyProgressDecision.vibe': 'Complete event-kind routing, ignored/non-text identity transitions, closed bounded token invariant, zero base/exact sum recurrence, native-validation admission flags, text/retry/failure frames, latched malformed telemetry and completion precedence; proved over the established integer domain. Native Number.isSafeInteger observations and provider/DoneText decoding are host boundaries (safe-usage-integer.ts).',
  'worker/liveDispatchDecision.vibe': 'Proved exact scan cursor and first-unmarked selection, no skipped unmarked post, terminal idempotency and one engine attempt per invocation, including refusal; storage-mark truth and engine execution are host boundaries.',
  'src/web/theatreDecision.vibe': 'Proved exact target selectors, speech cancellation/pause/resume/replacement priority, no duplicate speech on redraw, audio identity invalidation, bounded outcome labels, keyboard focus wrapping and the spotlight box clamps; native speech, DOM and persistence remain host boundaries.',
  'src/web/startupDecision.vibe': 'Proved explicit query precedence, preference writes, authoritative role-list membership/default, saved tutorial controls and the opposite-mode switch; native URL/storage effects and storage-failure fallback remain host boundaries.',
  'src/web/viewDecision.vibe': 'Proved refusal/status labels, entry display flags, send/transition choices, sandbox pane/response/action guards and media failure/motion choices. Rendering, asset lookup and actual DOM execution remain host boundaries.',
  "src/surfaces/commandDecision.vibe": "Proved own-post/reply correlation, exact ordered event-number accumulation, text/restart/terminal state, outcome and error mapping, and every command argument decision (plan kind/target, history reads, unknown epic, total, issue detail/resume, write refusal, wiki page, run wait, action failure; 0018 third-lane batch 1). UUID generation, streams and rendering are in commands.vibe.",
  "src/core/sequenceDecision.vibe": "Proved first matching post prefix, exact eligible source indexes in strict order, role/text projection, exclusion of failed/unfinished/tour answers and latest-turn window; worker/Reply.vibe executes the model on the turns chosen.",
  "src/core/sandboxDecision.vibe": "Proved sandbox integer kernel, iterative runtime traversals and quantified source-position contracts: exact running counts, interval usage and accumulation, remaining allowance, monotone clocks, refusal precedence, first-match lookup, identity fences and transition frames (0024). Its inputs are whole safe integers: sandboxMeter.vibe normalizes Date and IEEE-754 values before calling it.",
  'src/core/mockDecision.vibe': 'Exact keyword membership, first-match priority and fallback; proved for normalized prompts.',
  'src/core/protocolDecision.vibe': 'Conversation/body/write validation, exact route, write status, explicit backend choice, same-origin session and cookie; proved.',
  'src/core/clientProtocolDecision.vibe': 'Cursor and tour-step validation, live health and HTTP outcomes; proved.',
  'src/web/historyDecision.vibe': 'Proved history-page decisions (0020): late-outline, commit and matches response guards, one outline read at a time, the page merge with exact splice and one page per epic, page read offsets, hash and epic reads, the search guard and the exact scalar frame of every update arm.',
  'src/web/screenDecision.vibe': 'Exact six-field surface/tour projections, escape, palette, scroll, focus, stream and announcement decisions, and the viewport steps: a pause or a scroll off the bottom takes the next intent, every event raises it by at most one, only the newest intent on an active page scrolls. Finite coordinates are exact reals. Not proved: IEEE-754 subtraction (real-rounding.ts), nonfinite DOM coordinates, and an intent past 2^53-1 native events.',
  'src/history/mythical.vibe': 'Exact history transitions and unchanged fields, refusal precedence, first-match lookup, rank-bound induction and sequence capacity; notes are retained and trailers fold only into approved or landed commits; proved over validated safe integers (0020, unsafe-integer.ts).',
  "src/history/flowMachine.vibe": "Proved exact history authorization/run ordering, shared role thresholds, HTTP status/outcome mapping, plan validation/field initialization, open-epic membership and append prefix, signatures and labels, with executable mutations (0020). Removal order in toggleEpic is not stated (annotation-lambda.ts); membership is exact. Codecs live in LiveMythical.vibe, page/model transitions in historyApp.vibe and engine replay in flows.vibe, each noted there.",
  'src/web/issueDecision.vibe': 'Every decision the issues screen makes over plain values carries proved contracts: remembered operations, the role gate, step errors, actions, card and list loads, when a projection or data reply applies, the assignee after a change, recovery, failure and request text, and the parent; 107 executable mutations. `issues.vibe` and the `update` arms read data, build requests and run Commands, which remain host boundaries.',
  'src/web/paneDecision.vibe': 'The sandbox and wiki-editor arms of `update` as proved functions over plain data: the start action, the loaded sandbox, its notice and month warning, the wiki edit types, submit plan, begin and failure steps and error text; 52 executable mutations. main.vibe interprets the commands; Foldkit dispatch remains a host boundary.',
  'src/web/tourDecision.vibe': 'The tour controls and the event stream connection as proved functions over plain values: pause and resume, back, skip, sound, a late tour end, what a failed tour keeps, auto start and reconnection; 89 executable mutations. `update` reads the model and builds Commands, which remain host boundaries.',
  'src/web/updateDecision.vibe': 'The web update\'s decisions as proved functions over plain values: Escape\'s ladder, the applied event and the step after every message; 83 executable mutations. `update` reads the model and builds Commands, which remain host boundaries.',
  'src/core/decide.vibe': 'The sequencer: every accepted event is the next; a role grant is accepted exactly when canGrant admits it and an authorization exactly when the actor\'s role may take the action, every action, both refused forbidden; accepted action requests copy every field for a fresh id; steps and settlements are numbered exactly for an open run. Imported conversation.vibe contracts are axioms here and proved there.',
  'src/core/conversation.vibe': 'Production state machine: exact entry/role frames, action-run frames and exact drive, pause, resume and seek walkthrough fields and frames, pending source positions, unanswered order, replay cursor bounds, guards and policy contracts with executable mutations; stated integer/UTF-16 domain.',
  'src/core/issueGraphDecision.vibe': 'Proved (0018 fifth lane): from a forest, every issue write the host accepts leads to a forest: positive numbers, every parent the root or an issue, and no issue its own ancestor at any number of links, so no sequence of writes creates a cycle; the bounded first-match ancestor walk, created numbers above every number, and which edit changes a parent. GitHub owns live edges after the same canLinkIssues check.',
  'src/core/replayDecision.vibe': 'Proved (0018 fifth lane): replayLog is exactly the left fold of apply over the log; the live step recordedConversation applies and appends an accepted event, changes nothing on a refusal, and keeps the conversation equal to the replay of its log. Store durability and order, locking and PubSub delivery remain runtime boundaries.',
  'src/history/replayDecision.vibe': 'Proved (0018 fifth lane): replayHistory is exactly the left fold of replayEvent over the journal; the live step recordedHistory moves the history exactly as replaying the accepted event does, and liveHistoryReplays keeps the live history equal to the replay of the journal. Store durability and order, locking and PubSub delivery remain runtime boundaries.',
  'worker/replyReasons.vibe': 'Failure precedence and model reason codes; proved.',
  'worker/budgetDecision.vibe': 'Reservation admission: a call is admitted only when charges, open reservations and its own ceiling fit the limit, and holds that ceiling; settlement frees it and charges the usable report or the whole ceiling, once. Both preserve charges + reservations <= limit + over, where over counts only charges beyond their own reservation. Proved under the safe-sum precondition.',
  'src/core/replyDecision.vibe': 'Reply start/composition/settlement ordering model, its exact closed invariant and at-most-one stage bounds; append order and the durable start answer; proved.',
  'src/core/flowDecision.vibe': 'Tour active/ready/one-speaker/terminal ordering model, exact closed invariants and at-most-one stage bounds; tour terminal events, reading time, first undispatched source index, exact private visit/hold identities and scalar walk control choices; proved.',
};
const functionBoundaries = {
  // Lane vl-proveall3, batch 36: main's buckets for the mythical bootstrap.
  "src/actions/Actions.vibe:splitCommand": "Calls the proved commandCut (actionHostDecision, 0018 third-lane batch 36): the command before the first whitespace, the rest from it on, as typed. The outer trim, the /\\s/ search (regexp.ts) and the trimStart of the separator are host string boundaries.",
  "src/history/seed.vibe:bucketsOf": "Calls the proved topological and bucketOrder (bucketDecision, 0018 third-lane batch 36) over parent indexes; the sha-to-index Map and mapping indexes back to commits are the only other steps.",
  // Lane vl-proveall3, batch 35: history tools, surfaces and scripts.
  "src/history/tools.vibe:requestOf": "Copies the fields of the page kind the agent named, with empty defaults for absent ones: an exhaustive mapping of the `what` union to its request shape. No decision; the pages decide (pageDecision.vibe).",
  "src/history/tools.vibe:counted": "Telemetry: one metric and one log line per call by tool and outcome, never the request. No decision.",
  "src/history/tools.vibe:show": "Reads the page requestOf names (the match maps each request kind to its history read) and counts it; no decision.",
  "src/history/tools.vibe:answered": "Calls the proved writeRefusal and toolOutcome (toolDecision, 0018 third-lane batch 35); the history write itself decides (mythical.vibe).",
  "src/history/tools.vibe:start": "Forwards the start to answered; no decision.",
  "src/history/tools.vibe:note": "Forwards the note to answered; no decision.",
  "src/history/MythicalHistory.vibe:settled": "Turns an answer into a typed result: its own refusal fails, else its id. The refusal was decided by the history (mythical.vibe) and toolDecision.writeRefusal; nothing is chosen here.",
  "src/surfaces/cli-entry.vibe:main": "Reads the process arguments and VIBELANG_FACTORY and fails with CommandFailed when cli answers a nonzero status (the proved exitStatus). Process I/O is a host boundary.",
  "src/surfaces/cli.vibe:run": "Prints the command manifest; no decision.",
  "src/surfaces/cli.vibe:commandFor": "Calls the proved needsSession (processDecision, 0018 third-lane batch 35); global flags, the backend layer and rendering are host boundaries.",
  "src/surfaces/cli.vibe:cli": "Calls the proved parseFailure and exitStatus (processDecision); the Effect CLI parser and the console are host boundaries.",
  "src/surfaces/manifest.vibe:callback@22": "Formats one command's manifest section from its name, description and JSON schemas; no decision.",
  "src/surfaces/mcp-entry.vibe:main": "Reads the process arguments (the --mock flag) and VIBELANG_FACTORY and starts the server; process I/O is a host boundary with no other decision.",
  "src/surfaces/mcp.vibe:callback@11": "Builds one handler per command that runs it with the captured services; no decision.",
  "src/surfaces/mcp.vibe:serve": "Launches the stdio MCP server over the chosen backend (the proved prefersMock and liveHealth, backend.vibe); no decision.",
  "src/surfaces/mcp.vibe:mcp": "Calls the proved causeReport (processDecision); Cause inspection and the console are host boundaries.",
  "scripts/agent-context.vibe:generated": "Formats the generated module from the installed skill and version; the frontmatter regexp (regexp.ts), files and JSON encoding are host boundaries. No decision.",
  "scripts/agent-context.vibe:main": "Calls the proved contextStep (scriptDecision, 0018 third-lane batch 35); the --check flag, files and the console are host boundaries.",
  "scripts/fuzz-preflight.vibe:message": "Formats the missing packages and the install command; no decision.",
  "scripts/fuzz-preflight.vibe:preflight": "Collects the packages whose manifest is missing (filesystem checks, a host boundary) and calls the proved preflightFails (scriptDecision).",
  "scripts/fuzz-preflight.vibe:main": "Reads FUZZ_REPOSITORY_ROOT with the repository as its default and runs preflight; no decision.",
  "src/history/seed.vibe:notesOf": "Calls clip (the proved pairCut, stackDecision) on each line and the proved evidence scans through evidenceOf; pushOnce keeps each evidence line once, in order. Array concatenation is the only other step.",
  // Lane vl-proveall3, batch 34: the core flows, fixtures, refusals and wiki links.
  "src/core/issueFlows.vibe:callback@17": "Builds one Action and Flow per operation from the proved flowPolicyDecision answers (operationTier, keyedOperation, issueModelInvocable, readDeadline); the spreads only include what those answers select.",
  "src/core/issueFlows.vibe:issueFlow": "Indexes the flows built from the proved issueOperations at the proved issueOperationIndex (flowPolicyDecision), so every operation finds its own flow. No other decision.",
  "src/core/issueFlows.vibe:callback@36": "Binds each operation's action to IssueHost.perform; the outcome label (accepted or the failure's reason) is telemetry, and the failure is rethrown unchanged. No decision.",
  "src/core/issueFlows.vibe:authorizeIssue": "Calls the proved issuePermission (conversation.vibe); the outcome label, metric and log are telemetry.",
  "src/core/issueFlows.vibe:issueExecutionId": "Formats the execution id around a SHA-256 digest of the request identity; digest, JSON and text encoding are host boundaries. No decision.",
  "src/core/issueFlows.vibe:issueRecoveryId": "Formats a recovery id around a SHA-256 digest; no decision.",
  "src/core/wikiFlows.vibe:callback@18": "Builds one Action and Flow per operation from the proved flowPolicyDecision answers (operationTier, keyedOperation, wikiModelInvocable, readDeadline); the spreads only include what those answers select.",
  "src/core/wikiFlows.vibe:wikiEditFlow": "Indexes the flows built from the proved wikiOperations at the proved wikiOperationIndex (flowPolicyDecision), so every operation finds its own flow. No other decision.",
  "src/core/wikiFlows.vibe:callback@37": "Binds each operation's action to WikiHost.perform; the outcome label is telemetry and the failure is rethrown unchanged. No decision.",
  "src/core/wikiFlows.vibe:authorizeWiki": "Calls the proved wikiPermission (conversation.vibe) and wikiSubmissionAllowed (wikiDecision.vibe), both required; the outcome label, metric and log are telemetry.",
  "src/core/wikiFlows.vibe:wikiExecutionId": "Formats the execution id around a SHA-256 digest of the request identity; no decision.",
  "src/core/wikiFlows.vibe:wikiRecoveryId": "Formats a recovery id around a SHA-256 digest; no decision.",
  "src/core/specification.vibe:callback@17": "Builds the fixture review history from the fixture reviewers (data, not a decision).",
  "src/core/specification.vibe:revisedSpecificationState": "Calls the proved reviseSpecificationUnder, whose contract answers `spec` itself exactly when the text is unchanged, and the proved revisionEvent; the sequence increment over native numbers is a host boundary (unsafe-integer.ts).",
  "src/core/specification.vibe:performSpecification": "Calls the proved specificationRefusal, reviewSource, scriptedGrade, reviewAnswerAccepted and recordSpecificationReview (specificationDecision, conversation.vibe). The reviewer service, the clock, date formatting and the receipt link text are host boundaries.",
  "src/core/specification.vibe:requestedSpecificationReview": "The scripted agent's prompt match: a case-insensitive regexp and a Unicode-lowercase reviewer-name search (regexp.ts, unicode-case.ts), then the same issues flow; no decision beyond those boundaries.",
  "src/core/issueSchemas.vibe:vipDocument": "Formats the VIP document from the request's trimmed fields; native trim (Unicode whitespace) is a host boundary. No decision.",
  "src/core/issueSchemas.vibe:vipIssueBody": "Formats the tracking issue body from the request's trimmed fields; native trim is a host boundary. No decision.",
  "src/core/IssuesFactory.vibe:personOf": "Calls the proved fixtureLogin for a fixture role; telling a role from a person-reading function (typeof) is a host boundary.",
  "src/core/IssuesFactory.vibe:makeIssueStore": "Creates the fixture state and its lock; no decision.",
  "src/core/IssuesFactory.vibe:fixtureHost": "Calls the proved fixtureRoute (0018 third-lane batch 34) over issuePermission and agentRefused, then fixtureIssueIndex, fixtureFailure, fixtureDraft, proposes, carriesComment, stampsApproval, issueCreates, canLinkIssues, nextIssueNumber, issuesAfter and applyIssues. Host boundaries: the execution-id prefix test, native trim, the clock and ISO dates, the sequence increment (unsafe-integer.ts) and the Ref and lock.",
  "src/core/IssuesFactory.vibe:makeIssueFactory": "Calls the proved issuePermission through authorizeIssue, fixtureErrorReason, fixtureErrorUnwritten and fixtureParticipation. Host boundaries: the request's Schema check, the engine and its Cause inspection (a lone ExecutionIdentityConflict defect becomes a typed conflict), digests and the read counter (unsafe-integer.ts).",
  "src/core/toolRefusal.vibe:toolRefusal": "Calls the proved refusalField and refusalCode (toolRefusalDecision); reading `_tag` and the chosen field off an unknown error with typeof is a host boundary.",
  "src/core/walkthroughSteps.vibe:walkthroughStop": "Calls the proved stopIndex (tourDecision); NaN and Math.round over native reals are host boundaries (real-rounding.ts).",
  "src/core/wikiIndex.vibe:wikiPath": "Calls the proved pathOrIndex (an empty path is the index, 0018 batch 68), pageIdOf, pageIndex, sectionAnchor and wikiHref (wikiPageDecision). The /wiki and .md prefix and suffix regexps and the split at # are host boundaries (regexp.ts).",
  "src/core/wikiIndex.vibe:requestedWiki": "Calls the proved longestIncluded, wikiRequest and firstWithPrefix (wikiPageDecision). The wiki, designs and four-digit regexps and Unicode lowercasing are host boundaries (regexp.ts, unicode-case.ts).",
  "src/core/wikiLinks.vibe:wikiLink": "Calls the proved absoluteHref, lastSlash, resolvedSegments, linkPage, localLink and hashSuffix (wikiLinkDecision, 0018 third-lane batch 34). Splitting at # and /, the .md and trailing-slash regexps (regexp.ts) and the id membership tests over the page list are host boundaries.",
  // Lane vl-proveall3, batch 33: action invocations and the live clients.
  "src/actions/agent.vibe:deferredActions": "A selection proxy: every method awaits the selected Actions service and forwards its arguments unchanged. No decision; Deferred is a host boundary.",
  "src/actions/tools.vibe:actionTools": "Tool bindings forward each call to the Actions service (start, then read for the announcement; cancel) and answer its id. No decision; refusal text is the separately listed toolRefusal.",
  "src/actions/catalog.vibe:allowed": "Is the proved entryAllowed (catalogDecision) over the shared mayRun, given the entry's least role and runnable flag. No other decision.",
  "src/actions/execution.vibe:decode": "Schema decoding with its failure mapped to the `input` code; a host boundary (json-codec.ts).",
  "src/actions/execution.vibe:prepare": "Calls the proved invocationKind (the flow a tag prepares, else not-found) and outlineByDefault (actionHostDecision, 0018 third-lane batch 33). Host boundaries: the JSON-object test (typeof over Schema.Json), the `home` conversation default and Schema decoding of each payload.",
  "worker/historyInvocation.vibe:isHistory": "Calls the proved historyKind (actionsDecision); the type guard is its TypeScript signature.",
  "worker/historyInvocation.vibe:prepareHistory": "Calls prepare and the proved historyKind through isHistory; a post or tour is not-found. No other decision.",
  "src/actions/execution.vibe:refused": "Calls the proved refusedAnswer; Schema.is(HistoryAnswer) is a Schema boundary.",
  "src/actions/execution.vibe:operation": "Reads the running flow's execution id; no decision.",
  "src/actions/execution.vibe:historyRegistration": "Binds each history flow's authorize and record steps to the proved history authorizer and the history service; each step forwards its payload. No decision of its own: the history's own flows and sequencer decide (flowMachine.vibe, mythical.vibe).",
  "src/actions/execution.vibe:execute": "Runs the flow named by the invocation's kind with its payload under the run's id: an exhaustive one-to-one mapping, with no other decision. Engine execution is a host boundary.",
  "src/actions/execution.vibe:callback@107": "Forwards a sandbox start to the caller's device (ActionDevice); the factory decides (sandboxHostDecision).",
  "src/actions/execution.vibe:callback@108": "Forwards a sandbox stop to the caller's device (ActionDevice); the factory decides (sandboxHostDecision).",
  "src/actions/execution.vibe:callback@109": "Forwards a sandbox command to the caller's device (ActionDevice); the factory decides (sandboxHostDecision).",
  "src/actions/LiveActions.vibe:segmentOf": "URI encoding with its failure as the `input` code; a host boundary (uri-codec.ts).",
  "src/actions/LiveActions.vibe:LiveActions": "Calls the proved successStatus and exactOk (liveAnswerDecision), firstCommand and commandInput (the same input rule as the mock host) and sameRun (actionHostDecision, 0018 third-lane batch 33). The HTTP method's request builder, command tokenization (regexp.ts), JSON and Schema decoding (json-codec.ts), SSE framing, random ids, the run list's next-page header and the conversation replay (proved apply) are host boundaries.",
  "src/core/LiveAccounts.vibe:make": "Calls the proved accountRead, accountWrite and exactOk (liveAnswerDecision, 0018 third-lane batch 33). HTTP, SSE framing and Schema decoding are host boundaries; choose and signInAgent are unavailable on a live page.",
  "src/core/LiveIssues.vibe:liveIssues": "Calls the proved exactOk (liveAnswerDecision). The request (read without a body, else the posted request), HTTP and the Schema decoding of the failure and the state are host boundaries.",
  "src/core/LiveWiki.vibe:liveWiki": "Calls the proved exactOk (liveAnswerDecision). The page id's Schema check, URI encoding (uri-codec.ts), HTTP and the Schema decoding of the failure and the state are host boundaries.",
  // Lane vl-proveall3, batch 32: the sandbox host.
  "src/core/sandboxHost.vibe:receiptReason": "Calls the proved receiptCause; reading the optional field is the only other step.",
  "src/core/sandboxHost.vibe:generationOf": "Calls the proved storedNumber. The record lookup by a public conversation id and its typeof test are host boundaries over a JavaScript object (an inherited key is not state).",
  "src/core/sandboxHost.vibe:outputOf": "Calls the proved storedText. The record lookup by a public conversation id and its typeof test are host boundaries over a JavaScript object.",
  "src/core/sandboxHost.vibe:failureReason": "Calls the proved causeOf. Reading `_tag` and `reason` off an unknown error with typeof is a host boundary: LemmaScript has no `unknown` values.",
  "src/core/sandboxHost.vibe:observed": "Calls the proved stepOutcome for each answer and failureReason for each failure; the metric, log and span are telemetry with no decision.",
  "src/core/sandboxHost.vibe:makeSandboxHost": "Every choice calls sandboxHostDecision (0018 third-lane batch 32): admission (operationKey, sandboxConversation, forbiddenCaller, replayConflict, replayAnswer, freshAdmission, pendingGeneration, recordsGeneration from batch 50), recovery (recoveryOf), completion (completionStep, outOfMinutes, completionRefusal, receiptKind), metering (mustStopAll, leaseShare), the alarm (alarmKind), counters (safeRoom), the first name (firstSandbox) and commands (commandRefusal, commandOutput, clearsPending, transcriptStart, receiptRefused); the ledger is sandboxDecision's proved decideSandbox, applySandbox, runningCount and remainingMilliseconds. Host boundaries: the store, machines and clock, the semaphore, the Set of running commands, native Number.isSafeInteger (unsafe-integer.ts), id and transcript string formatting, and the order of effects (a pending operation is written before machine I/O), exercised by the sandbox flow, recovery and meter suites with faulty machines.",
  "src/core/flowPolicyDecision.vibe:issueOperations": "Proved: every issue operation is in the list the issue flows are built from.",
  "src/core/flowPolicyDecision.vibe:wikiOperations": "Proved: every wiki operation is in the list the wiki flows are built from.",
  "src/core/flowPolicyDecision.vibe:issueOperationIndex": "Proved: every one of the 13 issue operations is in issueOperations, at an index in range that holds it, so issueFlow always finds its own flow (the `!` in issueFlows.vibe never fails).",
  "src/core/flowPolicyDecision.vibe:wikiOperationIndex": "Proved: every one of the 4 wiki operations is in wikiOperations, at an index in range that holds it, so wikiEditFlow always finds its own flow (the `!` in wikiFlows.vibe never fails).",
  "src/actions/catalogDecision.vibe:entryAllowed": "Proved over the shared mayRun: an internal entry is never run; a viewer's entry, by anyone; a maintainer's, by a maintainer; any other least role, by a contributor or maintainer. The catalog's allowed, which every action door calls, is this decision.",
  "src/core/accountCookieDecision.vibe:sessionCookieOf": "Proved: an origin starting `https:` uses the host-prefixed session cookie, any other the plain one.",
  'src/history/trailerDecision.vibe:mythicalNameSpec': 'Proved matching refusal, name shape and digit/range properties. Defines the recursive capture reference; mythicalName proves equality with a loop over its digit run. Native capture equivalence is independently tested (0018 batch 30).',
  'src/history/seedSanitizeDecision.vibe:matchEnd': 'Proved endpoint bounds and totality. Its body defines the path/host/whitespace match specification; the runtime findMatchEnd proves equality to that definition. Native regex equivalence is tested, not a proved capture model (0018 batch 29).',
  'src/history/seedSanitizeDecision.vibe:boundaryEnd': 'Proved endpoint bounds and totality. Its body defines punctuation, closers and next-initial lookahead; findBoundaryEnd proves equality. Native regex equivalence is tested (0018 batch 29).',
  'src/history/seedSanitizeDecision.vibe:redactedFrom': 'Proved empty-suffix behavior, call safety and termination. Defines the exact ordered replacement recurrence; redactText proves that full recurrence. Native regex equivalence is tested (0018 batch 29).',
  'src/history/seedSanitizeDecision.vibe:boundariesFrom': 'Proved empty suffix, termination, strictly increasing positive endpoints within the source. Defines the endpoint recurrence, proved equal to sentenceEnds; native lookahead equivalence is tested (0018 batch 29).',
  "worker/Issues.vibe:issueWriteKey": "A SHA-256 digest of the request's identity as JSON: stable across recovery executions; JSON and the digest are host boundaries, nothing to decide.",
  "worker/Issues.vibe:verifiedVip": "Calls the proved personId (accountsDecision), reviewNumberText (workerDecision) and vipDocumentMatches (issueHostDecision): the marker's pull number is a positive decimal under the repository's pull prefix, and the native PR's author and document must match. A read's storage chooses keptReview; a write has none and asks GitHub. Host boundaries: the marker RegExp's matchAll (outside the RegExp subset), Number.isSafeInteger and the GitHub read.",
  "worker/Issues.vibe:keptReview": "Calls the proved carriesCode and issueFailureOf (issueHostDecision): only a failure a later attempt may clear is answered by the evidence kept from the last finished comparison, marked stale. Host boundaries: the GitHub read, the clock, Schema decoding of the kept evidence and storage I/O.",
  "worker/Issues.vibe:publicIssues": "Wiring: the signed-out issue host with no principal, over the cached public client when one is given.",
  // Lane vl-proveall3, batch 23: the mock merge queue.
  "src/history/MockMythical.vibe:seeded": 'Imports the bundled seed and decodes it with its Schema; no decision. JSON and Schema decoding are host boundaries.',
  "src/history/MockMythical.vibe:mockRepository": "readCommit calls the proved commitSource (memory for a revision no real commit has, else the header made before, else a new one), mainFile and madeMessage (mockMainDecision, 0018 third-lane batch 27). The sequencer read, the per-history index and the memory repository are host boundaries.",
  "src/history/MockMythical.vibe:mockMain": 'Calls the proved approvedIndices (each approved commit, once, in order) and landedCommit (its proved landed id, with a message whose trailer names it); mockMainDecision, 0018 third-lane batch 23.',
  "src/history/MockMythical.vibe:digestOf": 'Provides the WebCrypto digest service; no decision.',
  "src/history/MockMythical.vibe:MockMythical": 'Calls the proved executionKey (an operation\u2019s id by its digest, else the next count; 0018 third-lane batch 23). Pages forward to the proved page decisions; the engine, flows, digest and Ref are host boundaries.',
  // Lane vl-proveall3, batch 22: main as a fold reads it.
  "worker/Http.vibe:afterOf": "Calls the proved cursorAccepted (workerDecision, 0018 third-lane batch 44): a cursor is a canonical decimal of a safe integer; an absent cursor is zero. Host boundaries: URLSearchParams and Number.",
  "worker/MainLog.vibe:newCommits": 'Calls the proved newCommitOrder (mainLogDecision, 0018 third-lane batch 22) over each commit\u2019s id and parent ids, then formats the chosen commits.',
  "worker/MainLog.vibe:toCommit": 'Formats a commit: the 12-character id prefix and the title through seed titleOf (its proved first-line scan and native trim are recorded at titleOf). No decision.',
  "worker/MainLog.vibe:githubMain": 'Calls the proved pageAccepted (status 200) and readsAnotherPage (only after a full page, below MAX_PAGES), and newCommits (0018 third-lane batch 22). HTTP, headers, JSON and Schema decoding remain host boundaries.',
  // Lane vl-proveall3, batch 21: the API Worker's object bodies.
  "worker/apiObjects.vibe:visitorOf": "Wiring: a SHA-256 of the address Cloudflare saw, so the day's ledger counts a signed-out visitor without holding an address; an absent header is one shared visitor. The allowance is Budget.visit's (review R1 D4, Fable-D4-012).",
  "worker/BoundedBody.vibe:boundedText": "Host boundary: Effect's bounded body read (MaxBodySize) under the route's own byte limit, which the proved validBodyLength, validWriteLength and bodyLimit choose. A body over the limit is refused 413 and one that can't be read to its end 400; neither is ever read as an empty body.",
  "worker/apiObjects.vibe:objectOf": 'Native Durable Object stub lookup (`getByName`); a throw becomes `Unreachable`. No decision.',
  "worker/apiObjects.vibe:reached": 'Provides the request runtime to an RPC and maps its failure to `Unreachable`. No decision.',
  "worker/apiObjects.vibe:spendOf": "Forwards admit and spend to the day's budget object under the proved charge key (budgetDecision chargeKeyOf); the ledger's admission is the proved reserve/settle.",
  "worker/apiObjects.vibe:actionIdentity": 'Forwards session, role and permission RPCs to the accounts object; the trusted-caller choice is ActionIdentity fromAccounts. RPC transport remains a host boundary.',
  "worker/apiObjects.vibe:budgetBody": 'Starts the budget object over the proved reservation ledger (Objects.budget, budgetDecision reserve/settle).',
  "worker/apiObjects.vibe:historyBody": 'Calls the proved bootstrapsHistory (seed from main only at seq 0; 0018 third-lane batch 21). Pages, writes and the event stream forward to the proved history machine and page decisions; storage, GitHub reads and SSE remain host boundaries.',
  "worker/apiObjects.vibe:accountsBody": 'Calls the proved signedOutRoute: with sign-in unconfigured only /api/issues and /api/wiki are served, everything else is disabled (0018 third-lane batch 21). Account handling, layers and GitHub reads forward to Accounts, Issues and Wiki.',
  "worker/apiObjects.vibe:conversationBody": "Calls the proved alarmOwner, alarmName, alarmAgent and draftForbidden over the post Objects.heldPost names (0018 third-lane batch 21). Storage reads, the entrypoint, layers, the action host and the event stream remain host boundaries.",
  "worker/apiObjects.vibe:actionIndexBody": "Calls the proved actionRoot: a reply run `<id>-reply` lives in `<id>`'s conversation (0018 third-lane batch 21). Directory admission is ActionDirectory's proved indexedRun; RPCs remain host boundaries.",
  "worker/apiObjects.vibe:sandboxIdentityOf": 'Calls the proved sandboxRole: the account role only for an owner the sandbox permission admits, else viewer; the role is read only once admitted (0018 third-lane batch 21). Cookie principal resolution is Accounts.sandboxPrincipal.',
  "worker/apiObjects.vibe:accountFetch": 'Forwards an account route to the ProjectAccounts object; a failure to reach it is `Unreachable`. No decision.',
  "worker/apiObjects.vibe:apiFetch": 'Calls the proved crossOriginRefused, recordsParticipation, writeActor and actionRoot (0018 third-lane batch 21), and the proved accountRoute. Health reads map an Effect exit tag to observed/unreachable and name the day by its UTC ISO date; routing beyond these is the proved Http.vibe protocol. RPCs, metrics, logs and timeouts remain host boundaries.',
  "src/actions/MockActions.vibe:MockActions": "Calls actionHostDecision for settlement, owner refusal, actor identity, flow filters, exact run-id selection, slash-command input (commandInput, the live host's rule), a guided tour's pass (guidedTourPassed) and which cancel ends a tour (cancelEndsTour) and the cancellable states; authorization the proved allowed/mayRun and recording the proved decide and apply. Host boundaries: the run-number increment over native numbers (unsafe-integer.ts), command tokenization (regexp.ts) and JSON decoding (json-codec.ts), the factory policy and engine, scope state, fibers, PubSub publication and follower order, and the first authorized command in catalog order (authorization is effectful). No whole-host proof is claimed.",
  "worker/ActionDirectory.vibe:directory": "Calls the proved startConflict, cancelFlow, postFlow, reservedByOther and indexedRun (actionsDecision; postFlow 0018 third-lane batch 48: only a post reserves a reply child; reservedByOther vl-proveall3 batch 55: a child reserved for another post conflicts; indexedRun: only its own index or an unindexed child), matchingFlow and sameRun (actionHostDecision), isReplyChild (actionRunDecision) and the catalog's allowed and registration. Host boundaries: the newest-first native sort and subtraction (sort-membership.ts), JSON.stringify of the stored and requested runs, storage order, the role lookup, the journaled RequestAction and CancelAction flows and the identity-conflict defect test with its log and counter. No whole-directory ordering or exactly-once execution proof is claimed.",

  'src/web/actionModel.vibe:resultText': 'A refused answer reads through the proved historyRefusal; JSON/Schema decoding of the result is the json-codec.ts tool boundary.',
  'src/web/actionModel.vibe:actionsOf': 'Reads the optional actions field, else the initial screen: a default, no decision.',
  'src/web/actionModel.vibe:modeCommands': 'Calls the proved modeCommandTarget and modeCommandTitle (actionViewDecision) and builds the registered entry.',
  'src/web/actionModel.vibe:mergeRuns': 'Calls the proved modelDecision mergeRuns.',
  'src/web/actionModel.vibe:selectedStep': 'Calls the proved selectedStepIndex; -1 (a run with no steps) is no step.',
  'src/web/issues.vibe:issueNumber': 'Calls the proved issueParent; Number parsing and the safe-integer test are native host boundaries (unsafe-integer.ts).',
  'src/web/issues.vibe:issueRequest': 'Builds the request with the proved issueKey and issueRequestText; issueNumber as above.',
  'src/web/issues.vibe:issueFacts': 'Collects the facts the proved issueAction reads: the proved issuePermission for the retry and the proved issueGateOp operation, blank-field tests (trim) and the number a value names (Number, a host boundary).',
  'src/web/issues.vibe:issueRequestFor': 'Calls the proved issueRequestKind (retry, specification review or revision, operation) and builds that request.',
  'src/web/issues.vibe:issuesUpdate': 'Runs the proved issueAction, then follows the proved issueUpdatePlan (unchanged, state, resend, send, send and keep).',
  'src/web/markdown.vibe:blocks': 'Not proved: fenced-block parsing uses the fence and blank-line regexps (regexp.ts). Text stays text nodes; inline code pieces are the proved inlinePieces.',
  'src/web/markdown.vibe:inline': 'Calls the proved inlinePieces: even pieces text, odd pieces code, none empty.',
  'src/web/markdown.vibe:safeLink': 'Not proved: the scheme and control-character tests are regexps; verify/bugs/markdown-safe-link.ts reproduces the gap with the contract that a safe link is never javascript:.',
  'src/web/markdown.vibe:richInline': 'Not proved: inline code, bold and link parsing is one global regexp (regexp.ts); links pass through safeLink.',
  'src/web/markdown.vibe:visibleText': 'Concatenates a tree\'s text nodes; no decision.',
  'src/web/markdown.vibe:anchor': 'Not proved: heading anchors use casing and character-class regexps (regexp.ts, unicode-case.ts).',
  'src/web/markdown.vibe:compile': 'Not proved: block parsing (fences, headings, tables, lists, quotes, paragraphs) is regexp-driven (regexp.ts). Every node it builds holds text, never markup.',
  'src/web/markdown.vibe:classOf': 'Calls the proved markdownClass.',
  'src/web/markdown.vibe:render': 'Builds Foldkit Html from the compiled tree with the proved markdownClass; no other decision.',
  'src/web/markdown.vibe:toHtml': 'Builds HTML from the compiled tree: text and attribute values pass through the proved escapeHtml (no <, > or " in the output), classes through the proved markdownClass. Link resolution is the caller\'s.',
  "scripts/mythical-seed-program.vibe:log": "Not proved: native jj execution, newline framing and Schema/JSON decoding. The minimal JSON-codec reproduction is verify/bugs/json-codec.ts; process exit observation is a host boundary. No all-function proof is claimed.",
  "scripts/mythical-seed-program.vibe:titlesOf": "Calls seedInputDecision batchEnd and batchRevset for bounded half-open batches and exact present(id) alternatives. Native jj execution and Map writes remain unproved. Commit title normalization calls the proved firstLine scan through seed titleOf; its trim is native.",
  "scripts/mythical-seed-program.vibe:entriesOf": "Calls seedInputDecision receiptCommits (a present empty receipt is authoritative), shortCommits, queueText and knownTitles (input order and multiplicity). Not proved: JSON/Schema decoding, Set deduplication, queue projection and filesystem/jj execution; json-codec.ts records the codec gap.",
  "scripts/mythical-seed-program.vibe:main": "Calls the seed and history replay; their separate proofs do not prove this generator. Not proved: JSON encoding, refusal counting and generated-module formatting, configuration and filesystem writes. JSON encoding is the json-codec.ts tool boundary.",
  "src/history/areas.vibe:scopeOf": "Calls the proved titleScope (areaDecision, 0018 third-lane batch 25): the conventional and bare-prefix patterns decided by LemmaScript’s proved RegExp test, the first scope and the type by proved index walks, trimmed; the prefix lower-cased (exact on its ASCII characters).",
  "src/history/seed.vibe:sanitize": "Calls seedSanitizeDecision redactText for ordered path redaction, complete host words and whitespace runs (0018 third-lane batch 29), then wholeSentences. Native trim and call composition remain tested boundaries; regex equivalence is tested against the replaced literals.",
  "src/history/seed.vibe:endsSentence": "Calls the proved sentenceEnded (seedDecision, 0018 third-lane batch 24): the pattern\u2019s test, decided by LemmaScript\u2019s proved RegExp matcher.",
  "src/history/seed.vibe:titleOf": "Calls the proved firstLine (seedTextDecision, 0018 third-lane batch 26); the native trim is outside the proof.",

  "src/core/sandboxMock.vibe:memoryMachines": "Calls the proved command choice (sandboxMockDecision mockCommand: a redirected echo, cat, pwd, ls, echo, blank, else unavailable) and the current lease (currentLease: running at exactly that generation). The command regexps and the device's maps stay outside; they are tested.",
  "src/core/sandboxMock.vibe:makeMockSandboxes": "Wiring: the sandbox flows on the memory engine over the proved sandbox host (sandboxHost, sandboxDecision). The meter's alarm check belongs to the meter (vl-proof-strengthen); a flow error other than Refused or Unavailable is masked by a tag comparison the type checker narrows on.",
  "worker/ActionRuns.vibe:start": "Calls the proved start rule (actionRunDecision startRuns: a new or queued run, or a running post/tour needing recovery; terminal runs stay terminal), the settle rule and the settled state and result, and the proved conversationalFlow (Tour and Post) and openRootReply (a restarted tour was accepted: its first agent reply is open) (actionsDecision, 0018 batch 66). The role gate is the catalog's proved allowed. Not proved: storage, the request comparison (JSON), the engine and the sequencer; they are tested.",
  "worker/ActionRuns.vibe:traced": "Calls the proved reply child id (replyChildId) and replyChildEvent (a Post run's Reply events are its child's (actionsDecision, 0018 batch 66)). Not proved: the trace queue, the consumer fiber and the sequencer writes; they are tested.",
  "worker/ActionRuns.vibe:alarm": "Calls the proved history outcome (historyPassed), tour settle rule (tourSettles), post settle rule (agentRunsSettle and agentRun, actionsDecision, 0018 third-lane batch 48: a done post reply settles the agent-started runs), settled state and result, and conversationalFlow, openAgentReply (the open reply an engine failure fails), replyDone and replyFailed (done with a finished reply; failed by the engine or the reply's error) (actionsDecision, 0018 batch 66). Not proved: the engine, receipts, intent decoding and the sequencer; they are tested.",
  "worker/ActionRuns.vibe:cancel": "Calls the proved reply child test (isReplyChild) and cancellable states (actionHostDecision) and openAgentReply (the open reply a cancel fails (actionsDecision, 0018 batch 66)); the role gate is the catalog's proved allowed. Not proved: host cancellation, tour ending and the sequencer; they are tested. The proved runAccess refuses anyone but the run's owner and maintainers.",
  "worker/ActionRuns.vibe:make": "Wiring: one host per object incarnation; admit applies the catalog's proved allowed to the stored request and fails a run whose permission changed, and its open reply by the proved openAgentReply (actionsDecision, 0018 batch 66).",
  "worker/ActionRuns.vibe:callerOf": "Wiring: the caller the door identified, read at its current role each time a step asks. Nothing to decide.",
  "worker/ActionRuns.vibe:showsResult": "Calls the proved runAccess over the stored request's owner; a run with no owner is a guest's.",
  "worker/ActionRuns.vibe:readAs": "Forwards the proved runAccess's answer: every run's result, or none.",
  "worker/ActionRuns.vibe:read": "Wiring: decodes the sequencer's runs. Nothing to decide.",
  "src/core/MockAccounts.vibe:make": "Calls the proved self-grant rule (mockFactoryDecision selfGrant: only a signed-in person's own grant skips the roles gate), fixture logins, and the replay cursor and live tail the mock factory uses (afterCursor, replayedTo, liveEvent). Grants, authorization and roles are decide, apply and roleOf, proved in decide.vibe and conversation.vibe. Not proved: Refs, the lock, the engine and PubSub; they are tested.",
  "worker/Wiki.vibe:storageCall": "Host boundary: a rejected storage promise is the wiki's unavailable failure.",
  "worker/Wiki.vibe:jsonBytes": "Host boundary: the UTF-8 size of the JSON the object stores.",
  "worker/Wiki.vibe:digestWikiBytes": "Host boundary: a SHA-256 digest as hex.",
  "worker/Wiki.vibe:encodeWikiText": "Not proved: long text split between surrogate pairs into content-addressed chunks, with an escape for text that looks like a reference; wikiBoundary.coverage and WikiChunkSpillAndFactory.fuzz test the round trip and the limits.",
  "worker/Wiki.vibe:decodeWikiText": "Not proved: the inverse of encodeWikiText over stored chunks; a missing or malformed chunk is unavailable. Tested with it.",
  "worker/Wiki.vibe:dehydrateWikiRequest": "Forwards encodeWikiText over a request's base and text, and whether either was encoded.",
  "worker/Wiki.vibe:hydrateWikiRequest": "Forwards decodeWikiText over a request's base and text.",
  "worker/Wiki.vibe:dehydrateWikiState": "Not proved: encodes a state's long texts at falling thresholds until it fits the journal's entry limit, else unavailable; WikiChunkSpillAndFactory.fuzz tests each threshold.",
  "worker/Wiki.vibe:hydrateWikiState": "Forwards decodeWikiText over a state's pages and draft.",
  "worker/Wiki.vibe:serveWiki": "Calls the proved objectMethod (GET or POST), bodyLimit and withinBodyLimit (8 MiB; workerDecision, 0018 third-lane batch 46), request-key admission (issueHostDecision requestKey) and refusal status (issueHostDecision wikiRefusalStatus). The URL path, Number, the bounded read and JSON body decoding stay runtime boundaries. Batch 51: the path prefix (objectPath).",
  "worker/Wiki.vibe:wikiWriteKey": "Wiring: a SHA-256 of the write's identifying fields. Nothing to decide.",
  "worker/Wiki.vibe:publicWiki": "Wiring: serveWiki with no signed-in person, through the public reads client when given. Nothing to decide.",
  "src/core/wiki.vibe:wikiPath": "Calls the proved designs alias, page lookup and link (wikiPageDecision pageIdOf, pageIndex, wikiHref). The path normalization and section-name regexps stay boundaries (regexp.ts).",
  "src/core/wiki.vibe:wikiPage": "Calls the proved page lookup (pageIndex) on the path before any section; the split is native.",
  "src/core/wiki.vibe:wikiEditable": "Calls the proved editable rule (wikiPageDecision editable: a known page, never the generated decisions index).",
  "src/core/wiki.vibe:requestedWiki": "Calls the proved request precedence (wikiRequest), the longest named page id, earliest among ties (longestIncluded), and the first decision with the number (firstWithPrefix). The word and number regexps and case folding stay boundaries (regexp.ts, unicode-case.ts).",
  "worker/Wiki.vibe:wikiFilePath": "Calls the proved editable rule (wikiPageDecision editable); the path is the page under the repository root.",
  "worker/Wiki.vibe:wikiFailureOf": "Calls the proved refusalReason and carriesCode for a delegation refusal (a key conflict is invalid; an unknown or unavailable broker carries its retry code), and the proved failureReason and carriesCode for a GitHub failure (issueHostDecision, 0018 third-lane batch 40). Host boundaries: reading the broker reason off an unknown error (refusalOf) and the untyped details fields.",
  "worker/Wiki.vibe:githubWikiHost": "Calls the proved editable rule and unwritten mark (issueHostDecision wikiUnwritten: a first execution refused for conflict, empty or connect before writing). Not proved: GitHub reads and writes, draft storage, branch labels (regexp), review evidence and the order of writes; they are tested. Batch 51 (0018 third-lane): the edit refusal (wikiEditRefusal: stale base, blank or unchanged text), the same person throughout (sameActor), and the signed-out retry of a read after a connect failure (readRetriesSignedOut, connectFailure). Batch 55 (vl-proveall3): the request key every write needs (writeKeyMissing), the draft refusal (wikiDraftRefusal), the pinned base (pinnedConflict) and the retained draft's deletion (draftProposed).",
  "worker/Wiki.vibe:executeWiki": "Calls the proved request-key admission (issueHostDecision requestKey) and the role gate (authorizeWiki, proved in conversation.vibe). Not proved: engine polling and recovery, run inspection and the stored-payload comparison; they are tested. Batch 51: a retry of a settled failure (retriesSettledFailure) and joining a known receipt (joinsReceipt).",
  "src/core/WikiFactory.vibe:fixtureSource": "Calls the proved page lookup (wikiPageDecision pageIndex).",
  "src/core/WikiFactory.vibe:fixtureWikiHost": "Calls the proved fixture verdict (fixtureVerdict: read needs a known page; an edit needs a key, a known page and text; a save or proposal needs its base and a change), the editable rule and the review number. Not proved: draft and proposal bookkeeping in Refs and the lock; they are tested.",
  "src/core/WikiFactory.vibe:makeWikiFactory": "Wiring: the memory engine over the fixture host, the schema decode and the role gate (authorizeWiki, proved in conversation.vibe); an identity conflict reads as conflict, any other engine failure as failed.",
  "src/core/WikiFactory.vibe:makeWikiStore": "Wiring: empty Refs and a lock. Nothing to decide.",
  "src/core/WikiFactory.vibe:personOf": "Wiring: a fixture role names its fixture person, else the given identity is read. Nothing to decide.",
  "src/core/MockFactory.vibe:scripted": "Calls the proved reply choice (mockFactoryDecision replyKind: a requested specification review, then a wiki page, an issue to file or split, a sandbox, the history, else the script) and draft outcome; the script's first match is proved in mockDecision. Not proved: the prompt's regular expressions and case folding (regexp.ts, unicode-case.ts), the finds of the post's text and page label, answers that format numbers, and the durable actions; the flow and factory tests cover them.",
  "src/core/MockFactory.vibe:mockFactoryFor": "Calls the proved actor journal key (actorKey: neither a person and their device sign-in nor two ids share a journal), the restored id counter (never behind the journal), the replay cursor and live tail (afterCursor, replayedTo, liveEvent) and the tour-control step bound the Worker also uses (protocolDecision validTourStep). decide and apply are proved in decide.vibe and conversation.vibe. Not proved: locks, scopes, the engine, PubSub and streams; counter increments and lookups have nothing to decide. They are tested.",
  "src/core/MockFactory.vibe:cryptoOf": "Wiring: a supplied Digest, else the platform's Web Crypto. Nothing to decide.",
  "worker/Issues.vibe:issueFailureOf": "Calls the proved refusalReason and carriesCode for a delegation refusal (a key conflict is invalid; an unknown or unavailable broker carries its retry code), and the proved failureReason and carriesCode for a GitHub failure (issueHostDecision, 0018 third-lane batch 40). Host boundaries: reading the broker reason off an unknown error (refusalOf) and the untyped details fields.",
  "worker/Issues.vibe:githubHost": "Calls the proved issueWriteRefusal (0018 third-lane batch 41: title, missing, incomplete, empty and closed, in that order, before any write), agent refusal (flowPolicyDecision), task and VIP reading, assignee choice label and login, timeline text and unwritten mark (issueHostDecision). Not proved: GitHub paging and decoding, the VIP marker regexp, the parent URL parse (Number), the order of other assignees (localeCompare), the case-insensitive assignee check (toLowerCase), and the order of writes; they are tested. Batch 51 (0018 third-lane): the 50-page cap (issuePagesExhausted), own-repository parents (parentInRepository), the selected issue (selectsIssue), the connection every write but a draft needs (needsConnection), the same person throughout (sameActor), and the signed-out retry of a read after a connect failure (readRetriesSignedOut, connectFailure). Batch 55 (vl-proveall3): the request key every write needs (writeKeyMissing), the agent first among assignee choices (agentFirst; localeCompare orders the rest), a split's link only when GitHub has none (splitLinkNeeded), a link only for a changed parent (parentChanges). A truncated review or comment list is partial: the branch forwards the library's flag.",
  "worker/Issues.vibe:serveIssues": "Calls the proved objectMethod (GET or POST), bodyLimit and withinBodyLimit (32 KiB; workerDecision, 0018 third-lane batch 46), request-key admission and refusal status (issueHostDecision requestKey, refusalStatus). The URL path, Number, the bounded read and JSON body decoding stay runtime boundaries. Batch 51: the path prefix (objectPath) and the participation grant (grantsParticipation).",
  "worker/Issues.vibe:executeIssues": "Calls the proved request-key admission, agent refusal (flowPolicyDecision), receipt-gated Accepted projection, advancing revision, resumable operations and resume status (issueHostDecision). Not proved: engine polling and recovery, run inspection, the stored-payload comparison and storage I/O; they are tested. Batch 51: a retry of a settled failure (retriesSettledFailure) and joining a known receipt (joinsReceipt).",
  "worker/Issues.vibe:roleOf": "Calls the proved actorRole (actorDecision, 0018 batch 63): no principal acts as a viewer. The `??` only supplies filler the proof ignores when there is no principal.",
  "worker/Issues.vibe:kindOf": "Calls the proved actorKind (actorDecision, 0018 batch 63): an unstated kind is a person. The `??` only supplies filler the proof ignores when no kind is stated.",
  "worker/Issues.vibe:keyOf": "Calls the proved executionActor (actorDecision, 0018 batches 63 and 67): the execution key of the acting principal. The `??` only supplies filler the proof ignores when there is no principal.",
  "worker/Wiki.vibe:roleOf": "Calls the proved actorRole (actorDecision, 0018 batch 63): no principal acts as a viewer. The `??` only supplies filler the proof ignores when there is no principal.",
  "worker/Wiki.vibe:kindOf": "Calls the proved actorKind (actorDecision, 0018 batch 63): an unstated kind is a person. The `??` only supplies filler the proof ignores when no kind is stated.",
  "worker/Wiki.vibe:keyOf": "Calls the proved executionActor (actorDecision, 0018 batches 63 and 67): the execution key of the acting principal. The `??` only supplies filler the proof ignores when there is no principal.",
  "src/web/main.vibe:runAccount": "Its Model is the proved writeAccount (modelWrite.vibe): exactly the step's state over the Schema Model, every other field unchanged. Command construction (accountCommand) is property-tested in test/translation.property.test.vibe.",
  "src/web/main.vibe:accountCommand": "Translation: each proved account command becomes the Foldkit command of that name and arguments, checked for every variant by test/translation.property.test.vibe.",
  "src/web/main.vibe:runActions": "Its Model is the proved writeActions (modelWrite.vibe): exactly the step's panel state, every other field unchanged. Command construction (actionCommand) is property-tested in test/translation.property.test.vibe.",
  "src/web/main.vibe:actionCommand": "Translation: FocusComposer and LoadActions with its epoch exactly when the proved command has one (test/translation.property.test.vibe).",
  "src/web/main.vibe:runEscape": "Its Model is the proved escapeWrite (modelWrite.vibe): exactly the field the step's kind closes, every other field unchanged; the issues default is never read (proved escapeWritesIssues). Its close command per kind is property-tested in test/translation.property.test.vibe.",
  "src/web/main.vibe:endTour": "Its Model is the proved tourEndWrite over the proved endedTour of the proved tourEndScreen (modelWrite.vibe, tourDecision.vibe, screenRead.vibe): the screen given back, every other field unchanged. The four commands it sends are fixed.",
  "src/web/main.vibe:learnMore": "Its Model is the proved tourStartWrite over the proved startedTour of the proved tourStartScreen: the started screen, the theatre, a fresh tour client and a fresh client exactly when the conversation changes, every other field unchanged. A second Learn more returns the same Model. The commands it sends are fixed.",
  "src/web/main.vibe:recoverEndTour": "Its screen is the proved screenWrite of the proved failedScreenEnd over the proved screenOf; the dismissal follows touringHere (Machine.isTouring, proved). Resuming the walkthrough (driveWalkthrough) replays update's own messages.",
  "src/web/main.vibe:openPalette": "Its Model is the proved screenWrite of the proved setScreenPalette over the proved screenOf (modelWrite.vibe, screenDecision.vibe, screenRead.vibe): only the palette changes. The focus command follows the proved paletteChange.",
  "src/web/main.vibe:visitWiki": "Its Model is the proved wikiVisitWrite over the proved visitedWiki of the proved wikiVisitScreen (modelWrite.vibe, updateDecision.vibe, screenRead.vibe); the account changes only when its People pane docks. OpenWiki construction is wiring.",
  "src/web/main.vibe:sandboxAction": "Its Model is the proved sandboxWrite over the proved startSandboxAction of the proved sandboxScreen (modelWrite.vibe, paneDecision.vibe, screenRead.vibe): exactly the started screen, nothing else. The guard is the proved canSandboxAction; the operation id text and SandboxAction construction are wiring.",
  "src/web/main.vibe:runTourControl": "Translation of the proved tour move: ControlTour to this tab's tour with the proved action and step, nothing for none, Model unchanged (test/translation.property.test.vibe).",
  "src/web/main.vibe:minimizeSplash": "Calls the proved clickedChat (armDecision): minimizeScreen's screen, focus exactly when canMinimize holds.",
  "src/web/main.vibe:beginWikiEdit": "Calls the proved wikiBeginPlan and openedWikiEditor (wikiEditorDecision); the role rights are the proved wikiPermission; wikiEditable and the embedded page list are data.",
  "src/web/main.vibe:knownWikiSource": "Calls the proved knownSource (wikiEditorDecision): the first observed copy of the page, else the embedded one; beginWikiEdit reads it only for a wikiEditable page, which is always embedded.",
  "src/web/main.vibe:wikiDraft": "Calls the proved wikiDraft (screenRead.vibe): no waiting submission is an empty save, and an absent recovery key reads as empty.",
  "src/web/main.vibe:wikiRequest": "Calls the proved wikiRequest (screenRead.vibe): every field is the draft's, and an empty recovery key is no recovery key.",
  "src/web/theatreDecision.vibe:measuresMenu": "Specification restated: only the composer also frames the menu. Native element selection and geometry reads stay in the host.",
  "src/web/screenDecision.vibe:viewportActive": "Specification restated: an unhosted viewport is active; a hosted one requires chat with the palette closed. Native DOM selectors establish those observations.",
  "src/web/screenDecision.vibe:pageScrollable": "Specification restated: an unhosted page or content taller than its viewport can scroll. Native dimensions establish those observations.",

  "src/web/actionModel.vibe:completions": "Calls the proved slashMatches (modelDecision): exactly the commands whose text starts with the draft's first word while the menu is open and that word starts with /; none otherwise. Reading the draft's first word is a native regexp outside the proof.",
  "src/core/sandboxMeter.vibe:meterDelayMilliseconds": "Calls the proved meter delay (sandboxDecision meterDelay): between 1 ms and one interval, and before the interval exactly the first whole millisecond at which running × elapsed reaches the remaining allowance.",
  "src/history/areas.vibe:areaOf": "Calls the proved first area naming the scope (areaDecision areaIndex) on the proved titleScope (batch 25).",
  "src/history/seed.vibe:wholeSentences": "Calls the proved trailing-run scan and ordered positive sentence endpoints (seedSanitizeDecision sentenceTail and sentenceEnds, batch 29), sentenceEnded, fitsIn (batch 50) and sentenceCut (seedDecision). Native trim, string composition and final slice remain tested boundaries; the replaced lookahead is the independent test oracle.",
  "src/history/seed.vibe:evidenceOf": "Calls the proved evidence start (seedTextDecision evidenceStart, batch 26), paragraph step (seedDecision evidenceStep) and own-line test (ownsLine, batch 24). Splitting into lines, trimming and appending stay outside the proof.",
  "src/history/seed.vibe:intentsOf": "Fold titles read back through the proved foldedTitle: an empty stored title is the mythical commit's own. Intent order is the loop order; that every intent is accepted is tested, not proved.",
  "src/history/seed.vibe:seedOf": "Calls the proved entry use and join precedence (seedDecision entryUse, joins) on the proved regenerated-docs and revert decisions (seedTextDecision regeneratedTitle, revertedTitle, batch 26), and foldsIntoMerge and carriesOwnTitle (seedDecision, batch 50). Not proved: the commit graph walk, the claim of the oldest landed entry, epic order and id numbering (Maps).",
  // Policy tables whose contract is the table (0018, "Specifications restated").
  ...Object.fromEntries(['src/core/conversation.vibe:mayRun', 'src/core/conversation.vibe:runsOf', 'src/core/wikiDecision.vibe:wikiSubmissionAllowed', 'src/core/protocolDecision.vibe:accountRoute',
    'worker/budgetDecision.vibe:canCharge', 'worker/budgetDecision.vibe:chargeKeyOf', 'src/core/accountCookieDecision.vibe:cookieName', 'src/core/accountCookieDecision.vibe:signInCookieName',
    'src/core/accountCookieDecision.vibe:localOrigin', 'src/core/accountCookieDecision.vibe:cookieAccepted', 'src/actions/catalogDecision.vibe:leastRoleOf',
    'src/actions/catalogDecision.vibe:inputOf', 'src/core/identityDecision.vibe:postLabel'].map((key) => [key, 'Specification restated: the contract is the table the body computes. It fixes the meaning other proofs rely on and rejects an edit to the table, but proves no further property, nor that callers pass the right argument.'])),
  "src/history/seed.vibe:pushOnce": "Calls the proved note-line admission (seedDecision admitsLine).",
  "src/actions/catalog.vibe:registration": "Calls the proved least role and input kind (catalogDecision); titles and command names are labels.",
  "src/core/accountCookies.vibe:validSessionCookie": "Calls the proved local-origin and cookie acceptance rule; the URL parse and cookie regexps stay boundaries (uri-codec.ts, regexp.ts).",
  "src/core/mockReplies.vibe:chunks": "Calls the proved exact chunk boundaries (mockDecision chunksOf): joined in order the chunks are the reply.",
  "worker/Reply.vibe:promptOf": "Calls the proved prompt window, form and speaker label; string joining is formatting.",
  "src/core/flows.vibe:touring": "Calls the proved runningTour.",
  "src/core/docsTool.vibe:docsPage": "Calls the proved exact docs-path admission (docsDecision docsPath), equal to the earlier regexp on 4,010 compared paths.",
  "src/history/pages.vibe:matchesOf": "Calls the proved pair-safe search clip, match count and search predicate (pageDecision found: a nonempty needle that is the id or occurs in the lowered title); case folding and the stack sort are native (unicode-case.ts, sort-membership.ts) and stay boundaries.",
  "src/history/routes.vibe:pageRequestOf": "Calls the proved idAfter, digitsFrom and pageKind: outline, search, an m-commit id, then an e-epic id whose start is 1 to 9 digits, exactly as the replaced patterns; URLSearchParams and Number are native.",
  "src/history/routes.vibe:historyRouteOf": "Calls the proved routeKind and writeOf: GET events, a write path only by POST, else a GET at or under /api/history reads its page.",
  "src/core/accountCookieDecision.vibe:presentedSession": "Proved: on HTTPS only the host-prefixed session cookie; on a local HTTP origin the plain cookie when present (even empty), else the host-prefixed one (0018 third-lane batch 19).",
  "worker/Accounts.vibe:cookieOf": "Calls the proved presentedSession with the scheme of the request's original URL; URL parsing is native.",
  "worker/Accounts.vibe:make/presented": "Calls the proved presentedSession with the configured origin's scheme.",
  "src/history/wire.vibe:pathOf": "Formats the request's own kind with native encodeURIComponent, which throws on a lone surrogate (then undefined); no admission decision.",
  "src/history/pages.vibe:foldCounts": "Calls the proved per-key totals (pageDecision totals): each mythical commit maps to exactly the number of real commits folded into it, and one with none is absent.",
  "src/history/pages.vibe:headOf": "Calls the proved totalOf for the fold count (0 when nothing folds into the commit); the rest copies fields and counts notes.",
  "src/history/pages.vibe:stacked": "Calls the proved pageOrder: known epic positions order first, then rank; if either epic is absent, the previous rank fallback is preserved. Native sorting remains the runtime boundary (sort-membership.ts).",
  "src/history/pages.vibe:outlineOf": "Calls the proved totals and totalOf: each epic's commit count and folded real commits are exactly the sums over its commits, 0 for an epic with none; the open list is the stacked commits the proved unlanded keeps.",
  "src/history/pages.vibe:commitPageOf": "Wiring: a native find by id and filter by fold target, nothing to decide beyond equality. Ids are unique because apply plans only under an unseen id (proved in mythical.vibe).",
  "src/history/routes.vibe:pageOf": "Wiring: dispatches each request kind to its reader (outlineOf, epicPageOf, commitPageOf, matchesOf), each proved or calling proved decisions.",
  "src/history/pages.vibe:epicPageOf": "Calls the proved page start and count; Math.floor and the rank sort are native (finite-round.ts, sort-membership.ts) and stay boundaries.",
  "src/history/seed.vibe:clip": "Calls the proved fitsIn (seedDecision, batch 50) and pair-safe cut (stackDecision pairCut), so a clipped title or note never ends in half a character; the native trimEnd is outside the proof.",
  "worker/Sequencer.vibe:entryOf": "Calls the proved first-match entryIndex; undefined exactly when no entry has the id.",
  "src/core/wikiDecision.vibe:wikiSubmissionAllowed": "Proved exact person-only submission guard; reads and drafts remain agent-invocable. Principal authentication and actual external writes are host boundaries.",
  "src/history/roles.vibe:atLeast": "Calls the shared proved role threshold; validated roles use the existing authoritative standing order.",
  "src/history/routes.vibe:statusOf": "Calls proved exact forbidden/unavailable/other refusal HTTP status mapping; no codec decision here.",
  "src/history/flows.vibe:signature": "Calls proved exact name/agent signature projection.",
  "src/web/historyApp.vibe:pageOf": "Calls the proved epicIndex (historyDecision); the indexed read of the page is the result.",
  "src/web/historyApp.vibe:shownCommit": "Calls the proved commitShown; the commit-hash literal test is in the supported RegExp subset but is not annotated here.",
  "src/web/historyApp.vibe:hashReads": "Calls the proved hashRead; the hash literal tests are not annotated here, although in the supported RegExp subset; Command construction remains a host boundary.",
  "src/web/historyApp.vibe:shownReads": "Calls the proved hashRead, readOffsets and filterSearches; collecting Command values is Foldkit host work.",
  "src/web/historyApp.vibe:update": "Each arm calls its proved historyDecision guard or frame (outlineArrival, commitApplies, matchesApply, eventArrival, navigatedFrame and the other nine-field frames, toggleEpic, epicOpenReads, validPlanField, planFields, resolvedRole, signedRole, initialEpic) and spreads it over the model; the HistoryMessage match, the model spread and Command construction are Foldkit types LemmaScript cannot read.",
  "src/web/historyApp.vibe:reasonOf": "Calls the proved failureReason; telling Refused from Unavailable is the Effect error channel.",
  "src/web/historyApp.vibe:execute": "A read the Mythical service could not answer (a caught failure) answers FailedRead, else its Got message; a write calls the proved wroteCleanly. Service calls and Schema message construction are host boundaries.",
  "src/web/historyApp.vibe:settledMessage": "Calls the proved wroteCleanly; Schema message construction is host work.",
  "src/web/historyApp.vibe:subscriptions": "Calls the proved closesDialog; DOM event streams and the location hash are host reads.",
  "src/web/historyApp.vibe:allowed": "Calls the shared proved role threshold; no duplicate role ranking.",
  "src/web/historyView.vibe:badgeOf": "Calls proved exact commit-state badge mapping; HtmlBuilder execution is outside this label policy.",
  "src/web/historyView.vibe:refusalText": "Calls proved exact product refusal labels and unknown-label preservation.",
  "src/history/mythical.vibe:replayEvent": "Retains every apply transition/frame over a validated safe event, including unchanged full snapshots; proved without weakening apply's below-capacity precondition.",
  "src/history/replayDecision.vibe:replayHistory": "Proved safe monotone cursor bounds, rank-below-cursor preservation, exact final cursor for contiguous validated events, and that the result is exactly the left fold replayedHistory, which the live step extends (0018 fifth lane). Store ordering remains a runtime boundary.",
  "src/history/mythical.vibe:decideWithinCapacity": "Exact capacity refusal and every decide postcondition, including append/insertion rank, lifted through the production wrapper; proved.",
  "src/history/seed.vibe:replay": "Calls proved capacity decision and apply; safe-limit overflow fixed by failing-first regressions. Complete intent-fold/refusal-order contracts and arbitrary malformed starting snapshots remain unproved.",
  "src/core/conversation.vibe:applyIssues": "Exact next-numbered observation replacement and stale/future no-op; requires a safe sequence below capacity. The host cursor domain remains to audit (0022).",
  "src/core/conversation.vibe:issuePermission": "Exact least-role permission for each issue operation, through the shared role policy (0022).",
  "src/core/conversation.vibe:issuePolicyAction": "Exact mapping of each issue operation to the shared authorization action (0022).",
  "src/core/issueGraphDecision.vibe:issueAncestorAt": "Specification measure only: zero steps retain the start; each positive step uses the first matching record parent, root zero is absorbing and missing records return -1. Each step clause is proved independently and mutated.",
  "src/core/IssuesFactory.vibe:noteOf": "The event line each edit adds to its issue: product text, no decision. The edit itself goes through the proved issuesAfter.",
  "src/core/issueGraphDecision.vibe:canLinkIssues": "Accepted links have positive distinct existing child identities and a bounded first-match parent path reaching the root without the child; issuesAfter proves from this guarantee that the link keeps the issues a forest (0022, 0018 fifth lane).",
  "src/core/conversation.vibe:setCommitment": "Exact commit/uncommit assignment and task state; all issue identity, tree, content and review fields preserved. Commit requires nonempty assignee (0022).",
  "src/core/conversation.vibe:approveVip": "Only a maintainer person with nonempty identity and time can accept an in-review VIP; task and issue identity are preserved (0027).",
  "src/core/conversation.vibe:declineVip": "An in-review VIP becomes Declined and closed, preserving its task; other states are unchanged (0027).",
  "src/core/conversation.vibe:specificationReviewPasses": "Exact same-revision LGTM/A- or better with a nonempty review receipt (0027).",
  "src/core/conversation.vibe:specificationAccepted": "The project keep policy validates the retained complete passing panel, or the latest complete panel in an older snapshot (0027).",
  "src/core/conversation.vibe:unansweredSpecificationReview": "Exact empty answer, grade, revision and link (0027).",
  "src/core/conversation.vibe:reviseSpecification": "Changed content increments the immutable revision and retains the accepted panel under keep; reset clears all answers and the panel; equal content is unchanged (0027).",
  "src/core/conversation.vibe:recordSpecificationReview": "Only the bound reviewer records their current-revision verdict and receipt; unrelated seats, revision, text and the accepted panel are preserved (0027).",
  "src/core/issueHostDecision.vibe:reviewActions": "Exact admissibility and remaining label/close actions after a partial review; GitHub action execution is outside this decision (0022)."
};
const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const logicNodes = new Set(['IfStatement', 'SwitchStatement', 'WhileStatement', 'DoWhileStatement',
  'ForStatement', 'ForInStatement', 'ForOfStatement', 'ConditionalExpression', 'LogicalExpression',
  'BinaryExpression', 'UnaryExpression', 'UpdateExpression', 'AssignmentExpression', 'MatchExpression']);
function children(node) {
  return Object.entries(node).filter(([key]) => !['tokens', 'comments', 'loc', 'range'].includes(key))
    .flatMap(([, value]) => Array.isArray(value) ? value : [value])
    .filter(value => value && typeof value === 'object' && typeof value.type === 'string');
}
function containsLogic(node) {
  if (functions.has(node.type)) return false; // Nested functions have their own inventory row.
  return logicNodes.has(node.type) || (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression'
    && (['filter', 'find', 'findIndex', 'some', 'every', 'includes', 'has', 'indexOf', 'lastIndexOf', 'sort', 'reduce', 'test', 'exec', 'slice', 'join', 'map', 'stringify', 'startsWith', 'endsWith', 'trim', 'toLowerCase', 'toUpperCase', 'max', 'min', 'round', 'floor', 'ceil', 'abs', 'parseInt', 'parseFloat'].includes(node.callee.property?.name) || /^is[A-Z]/.test(node.callee.property?.name ?? '')))
    || children(node).some(containsLogic);
}
const effectRoots = new Set(['Effect', 'Ref', 'Queue', 'PubSub', 'Semaphore', 'Clock', 'Console', 'Logger', 'Runtime', 'Dom', 'document', 'window']);
const domEffects = new Set(['focus', 'blur', 'scrollTo', 'scrollIntoView', 'setAttribute', 'appendChild', 'removeChild', 'addEventListener', 'removeEventListener', 'getBoundingClientRect', 'querySelector', 'querySelectorAll']);
// Recognize concrete native APIs; RegExp.exec and a Map named storage remain logic.
function memberPath(node) {
  if (node?.type === 'Identifier') return [node.name];
  if (node?.type !== 'MemberExpression' || node.computed || node.property?.type !== 'Identifier') return undefined;
  const prefix = memberPath(node.object);
  return prefix && [...prefix, node.property.name];
}
function containsEffects(node) {
  if (functions.has(node.type)) return false;
  if (node.type === 'CallExpression') {
    const parts = memberPath(node.callee);
    if (parts && (parts.join('.') === 'Date.now'
      || parts.slice(-3).join('.') === 'storage.sql.exec'
      || (parts.at(-3) === 'raw' && parts.at(-2) === 'storage'
        && ['get', 'put', 'list', 'delete'].includes(parts.at(-1))))) return true;
    let root = node.callee;
    while (root?.type === 'MemberExpression') root = root.object;
    if (effectRoots.has(root?.name) || ['fetch', 'setTimeout', 'queueMicrotask'].includes(root?.name)
      || (node.callee?.type === 'MemberExpression' && domEffects.has(node.callee.property?.name))) return true;
  }
  if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression'
    && ['scrollTop', 'scrollLeft', 'innerHTML', 'textContent'].includes(node.left.property?.name)) return true;
  return children(node).some(containsEffects);
}
// A lemma: a proved function whose executable body is `return true`, or `return <base> ? true : <itself>(...)`, its
// induction. The contract and its assertions are the proof; no executable decision is left for a mutant to change.
function lemmaBody(node, name) {
  const body = node.body?.type === 'BlockStatement' ? node.body.body : [];
  if (body.length !== 1 || body[0].type !== 'ReturnStatement') return false;
  const truth = value => value?.type === 'Literal' && value.value === true;
  const value = body[0].argument;
  return truth(value) || (value?.type === 'ConditionalExpression' && truth(value.consequent)
    && value.alternate?.type === 'CallExpression' && value.alternate.callee?.type === 'Identifier' && value.alternate.callee.name === name);
}
// The contract block LemmaScript reads sits directly above its function: `//@` lines, optionally after a doc comment.
// `pnpm verify` checks every file holding a `//@ verify` directive (verify/sources.py), so such a function is proved.
const VERIFY = /^[ \t]*\/\/@[ \t]+verify\b/;
function inventorySource(file, source) {
  const rel = path.relative(app, file);
  const parsed = spawnSync(path.join(app, 'node_modules/.bin/vibelang'), ['--estree', file],
    { input: source, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }); // The generated wiki's AST passed 16 MiB.
  if (parsed.error || parsed.status !== 0) throw Error(`${rel}: compiler AST failed: ${parsed.error?.message ?? parsed.stderr}`);
  const result = JSON.parse(parsed.stdout);
  if (result.error || !result.ast) throw Error(`${rel}: compiler parse failed: ${result.error?.message ?? 'missing AST'}`);
  const rows = [];
  // A function whose leading comment block holds LemmaScript's verify directive (VERIFY, the harness's own pattern,
  // sources.py) is checked by `pnpm verify`, with the callbacks inside it; an `ensures` there makes it a contract.
  function annotationAt(start, pattern) {
    const before = source.slice(0, start).split('\n');
    for (let i = before.length - 2; i >= 0 && (/^[ \t]*\/\//.test(before[i]) || !before[i].trim()); i--) {
      if (pattern.test(before[i])) return true;
    }
    return false;
  }
  function markedAt(start) { return annotationAt(start, VERIFY); }
  function postconditionAt(start) { return annotationAt(start, /^[ \t]*\/\/@[ \t]*ensures\b/); }
  // Each row's own `if` and conditional tests, split into operands at `&&`, `||` and `!`, with the plain names each
  // calls and the name a bare flag reads; and each `const` name with the names its value calls. verify/branches.cjs
  // reads them. Not enumerable, so the table and row fixtures are unchanged.
  // A plain call, or a call through an imported namespace (`Continuation.canSpeakTour(run)`: a capitalized object).
  const calledNames = node => (node.type === 'CallExpression' && node.callee?.type === 'Identifier' ? [node.callee.name]
    : node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && !node.callee.computed
      && node.callee.object?.type === 'Identifier' && /^[A-Z]/.test(node.callee.object.name) ? [node.callee.property.name] : [])
    .concat(children(node).flatMap(calledNames));
  const operands = node => node.type === 'LogicalExpression' && node.operator !== '??' ? [...operands(node.left), ...operands(node.right)]
    : node.type === 'UnaryExpression' && node.operator === '!' ? operands(node.argument) : [node];
  // A presence or variant test, or a host type guard: whether a value is there, which variant it is, or whether a
  // number is an integer. The audit found no decision of its own in these (0018, "Decisions in shell rows").
  const absent = node => (node?.type === 'Literal' && node.value === null) || (node?.type === 'Identifier' && node.name === 'undefined');
  const tagRead = node => node?.type === 'ChainExpression' ? tagRead(node.expression)
    : node?.type === 'MemberExpression' && !node.computed && node.property?.name === '_tag';
  const text = node => node?.type === 'Literal' && typeof node.value === 'string';
  const GUARDS = new Set(['Option.isSome', 'Option.isNone', 'Exit.isSuccess', 'Exit.isFailure', 'Either.isLeft', 'Either.isRight',
    'Result.isSuccess', 'Result.isFailure', 'Array.isArray', 'Number.isSafeInteger', 'Number.isInteger', 'Number.isFinite']);
  const neutral = node => (node.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(node.operator)
      && (absent(node.left) || absent(node.right) || ((tagRead(node.left) || tagRead(node.right)
        || (node.left.type === 'UnaryExpression' && node.left.operator === 'typeof')) && (text(node.left) || text(node.right)))))
    || (node.type === 'CallExpression' && GUARDS.has(memberPath(node.callee)?.join('.')));
  const flagName = node => node.type === 'Identifier' ? node.name
    : node.type === 'MemberExpression' && !node.computed ? flagName(node.object) : node.type === 'ChainExpression' ? flagName(node.expression) : undefined;
  const branchOf = (node, kind, tested) => ({ line: source.slice(0, node.range[0]).split('\n').length, kind,
    test: source.slice(tested.range[0], tested.range[1]).replace(/\s+/g, ' '),
    operands: (kind === '??' ? [tested] : operands(tested)).map(operand => ({ calls: calledNames(operand), flag: flagName(operand), neutral: kind !== '??' && neutral(operand),
      compared: operand.type === 'BinaryExpression' && ['===', '!==', '<', '>', '<=', '>='].includes(operand.operator)
        ? (operand.right.type === 'Literal' ? flagName(operand.left) : operand.left.type === 'Literal' ? flagName(operand.right) : undefined) : undefined })) });
  const LOOPS = new Set(['WhileStatement', 'DoWhileStatement', 'ForStatement']);
  const TESTS = new Set(['includes', 'has', 'startsWith', 'endsWith', 'test', 'isArray', 'isSafeInteger', 'isInteger', 'isFinite', 'isNaN', 'hasOwn']);
  const COMBINATORS = new Map([
    ...['Effect', 'Stream'].flatMap(root => ['catch', 'catchAll', 'catchCause', 'catchTag', 'catchTags', 'orElse', 'orElseSucceed', 'orElseFail']
      .map(name => [`${root}.${name}`, 'catch'])),
    ['Option.getOrElse', 'default'], ['Either.getOrElse', 'default'], ['Option.orElse', 'default'],
    ...['Effect.match', 'Effect.matchEffect', 'Effect.matchCause', 'Option.match', 'Either.match', 'Exit.match', 'Result.match'].map(name => [name, 'match']),
    ['Effect.when', 'when'], ['Effect.unless', 'when'], ['Stream.when', 'when'],
  ]);
  // A handler can be a whole effect block, so a fallback's or combinator's record is cut at 120 characters.
  const capped = branch => branch.test.length > 120 ? { ...branch, test: branch.test.slice(0, 117) + '...' } : branch;
  const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=']);
  // Where a value goes: an argument, an array element, an object property, a `const`, an assignment, or a return.
  const slot = (node, parent) => ((parent?.type === 'CallExpression' || parent?.type === 'NewExpression') && parent.arguments.includes(node) ? 'passed'
    : parent?.type === 'ArrayExpression' ? 'passed'
    : (parent?.type === 'Property' && parent.value === node) || (parent?.type === 'VariableDeclarator' && parent.init === node)
      || (parent?.type === 'AssignmentExpression' && parent.right === node) ? 'stored'
    : parent?.type === 'ReturnStatement' || (functions.has(parent?.type) && parent.body === node) ? 'returned'
    : undefined);
  // A list predicate's body is already its own branch (`filter`, `find`, ...).
  const predicates = new WeakSet();
  function walk(node, parent, parents = [], provedParent = false, owner = undefined) {
    let next = parents;
    let proved = provedParent;
    // A predicate handed to a list method (`items.filter(i => i.state === "open")`): which items a count or list holds.
    const predicate = functions.has(node.type) && node.body?.type !== 'BlockStatement' && parent?.type === 'CallExpression'
      && parent.arguments?.[0] === node && parent.callee?.type === 'MemberExpression'
      && ['filter', 'find', 'findIndex', 'findLast', 'some', 'every'].includes(parent.callee.property?.name)
      && ['BinaryExpression', 'LogicalExpression', 'UnaryExpression', 'CallExpression'].includes(node.body?.type) ? node.body : undefined;
    // The tested expression of each choice: an `if` or conditional test, a `switch` discriminant, the left side of a
    // `??` (what shows when it is absent), an `&&` or `||` used as a value rather than as a test (`ok && h.div(...)`),
    // and a loop's test (how many times its body runs, batch 71).
    // A literal test (`while (true)`) leaves the loop only through its own `if`s, already branches.
    const loop = LOOPS.has(node.type) && node.test && node.test.type !== 'Literal' ? node.test : undefined;
    const tested = predicate ?? loop ?? ((node.type === 'IfStatement' || node.type === 'ConditionalExpression') ? node.test
      : node.type === 'SwitchStatement' ? node.discriminant
      : node.type === 'LogicalExpression' && node.operator === '??' ? node.left
      : node.type === 'LogicalExpression' && !['LogicalExpression', 'UnaryExpression', 'IfStatement'].includes(parent?.type) && !(parent?.type === 'ConditionalExpression' && parent.test === node)
        && !(LOOPS.has(parent?.type) && parent.test === node) ? node
      : undefined);
    const kind = node.type === 'SwitchStatement' ? 'switch' : node.type === 'LogicalExpression' ? node.operator : predicate ? parent.callee.property.name
      : loop ? (node.type === 'ForStatement' ? 'for' : 'while') : 'if';
    if (owner && tested?.range && !predicate) {
      owner.branches.push(branchOf(node, kind, tested));
    }
    // A comparison, or a negation of a non-literal, passed or stored as a value (`h.AriaSelected(index === highlight)`,
    // `disabled: count === 0`): the value is a decision as much as an `if` test is (0018, "Decisions in views").
    // A default value (`door = "slash"`, `{ k = 1 }`) chooses what an absent argument or field reads as, as a `??`
    // does (batch 72). Its operand is the whole default, so one that calls a proved function is that function's choice.
    if (owner && node.type === 'AssignmentPattern' && node.range) owner.branches.push(branchOf(node, 'default', node));
    // An error fallback (batch 73): a `catch` expression's handler or a `try`'s `catch` block chooses what a failure
    // answers.
    const fallback = node.type === 'VibeCatchExpression' ? node.handler : node.type === 'CatchClause' ? node.body : undefined;
    if (owner && fallback?.range) owner.branches.push(capped(branchOf(node, 'catch', fallback)));
    // The same choices written as Effect, Option, Either or Stream combinators (batch 75): a `catch*` or `orElse`
    // handler, a `getOrElse` default, a `match` and a `when` condition, each by its last argument.
    const combinator = node.type === 'CallExpression' ? COMBINATORS.get(memberPath(node.callee)?.join('.')) : undefined;
    if (owner && combinator && node.arguments.at(-1)?.range) owner.branches.push(capped(branchOf(node, combinator, node.arguments.at(-1))));
    if (predicate) predicates.add(predicate);
    // A membership, prefix or pattern test (`ids.includes(page)`, `url.startsWith("https:")`, `/x/.test(s)`) counts the
    // same way (batch 74); a host type guard among them (`Number.isSafeInteger`) is neutral by the operand rule.
    if (owner && slot(node, parent) && !predicates.has(node) && ((node.type === 'BinaryExpression' && COMPARISONS.has(node.operator))
      || (node.type === 'UnaryExpression' && node.operator === '!' && node.argument.type !== 'Literal')
      || (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && TESTS.has(node.callee.property?.name)))) {
      owner.branches.push(branchOf(node, 'value', node));
    }
    if (owner && node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
      owner.bindings.push({ name: node.id.name, calls: calledNames(node.init) });
    }
    if (functions.has(node.type) && node.body) {
      // ESTree ranges index the ORIGINAL JavaScript string (UTF-16). Projection
      // mappings instead use UTF-8 bytes and include generated $gen wrappers.
      const method = parent?.type === 'MethodDefinition' || (parent?.type === 'Property'
        && (parent.method || parent.kind === 'get' || parent.kind === 'set'));
      const declaration = method ? parent : node;
      const range = declaration.range;
      if (!range || range[0] < 0 || range[1] > source.length || range[0] >= range[1]) {
        throw Error(`${rel}: executable function has no valid original-source range`);
      }
      const line = source.slice(0, range[0]).split('\n').length;
      const name = node.id?.name ?? (parent?.type === 'VariableDeclarator' ? parent.id?.name : undefined)
        ?? (['Property', 'MethodDefinition'].includes(parent?.type) ? parent.key?.name ?? parent.key?.value : undefined)
        ?? `callback@${line}`;
      // Look only at the original declaration header: strings/comments and nested
      // effect functions do not turn a plain enclosing function into an Effect.
      const header = source.slice(range[0], node.body.range[0]);
      const effectful = /^(?:(?:export|default|static|public|private|protected|override)\s+)*effect\b/.test(header.trim()) || node.async || containsEffects(node.body);
      proved = provedParent || (parents.length === 0 && markedAt(range[0]) ? (postconditionAt(range[0]) ? 'contract' : 'wellformedness') : false);
      const category = proved ? 'proved' : effectful ? 'effectful shell' : (containsLogic(node.body) || boundaries[rel] ? 'pure logic' : 'wiring');
      const boundary = boundaries[rel];
      const provedBoundary = proved && boundary && !boundary.startsWith('Proved') ? 'Proved: ' + boundary : boundary;
      const limited = proved === 'wellformedness' ? 'Checked without a behavioral postcondition; only emitted body-safety obligations are checked.' : undefined;
      const label = [...parents, name].join('/');
      const why = functionBoundaries[`${rel}:${label}`] || functionBoundaries[`${rel}:${parents[0] ?? name}`] || limited || provedBoundary || shellBoundaries[rel]
        || (proved ? 'Proved: marked `//@ verify`; Dafny checks its contract and every precondition it calls (`pnpm verify`).' : undefined) || (category === 'wiring'
        ? 'Forwards values, constructs a schema/view/layer, or calls the owning API; no admission or state decision.'
        : 'Not yet proved: production logic must be extracted or its tool boundary reproduced; behavioral tests are not a proof.');
      owner = { file: rel, line, label, category, why, proof: parents.length === 0 ? proved : false,
        lemma: parents.length === 0 && proved === 'contract' && lemmaBody(node, name) };
      Object.defineProperty(owner, 'branches', { value: [], enumerable: false });
      Object.defineProperty(owner, 'bindings', { value: [], enumerable: false });
      // A function whose whole body returns one plain call delegates its decision to that function.
      const only = node.body.type === 'BlockStatement' ? (node.body.body.length === 1 && node.body.body[0].type === 'ReturnStatement' ? node.body.body[0].argument : undefined) : node.body;
      Object.defineProperty(owner, 'delegate', { value: only?.type === 'CallExpression' && only.callee?.type === 'Identifier' ? only.callee.name : undefined, enumerable: false });
      rows.push(owner);
      next = [...parents, name];
      if (predicate) owner.branches.push(branchOf(node, kind, predicate));
    }
    for (const child of children(node)) walk(child, node, next, proved, owner);
  }
  walk(result.ast);
  return rows;
}
/** The production sources the inventory enumerates, never generated output. */
function sourceFiles() {
  // Build output is not source: `pnpm wiki:build` writes the gitignored src/assets/wiki.generated.vibe (data only).
  return ['src', 'worker', 'scripts'].flatMap(d => scan(path.join(app, d))).filter(file => !file.endsWith('.generated.vibe'));
}
const MARKERS = /<!-- inventory:start -->[\s\S]*?<!-- inventory:end -->/;
/** The decision text with its inventory table regenerated from `rows`. */
function withTable(before, rows) {
  const table = `<!-- inventory:start -->\n${rows.length} executable functions, callbacks and effect blocks, enumerated from the compiler's original-source AST.\n\n| File and line | Function | Class | Proof or reason |\n| --- | --- | --- | --- |\n${rows.map(row => `| \`${row.file}:${row.line}\` | \`${row.label}\` | ${row.category} | ${row.why} |`).join('\n')}\n<!-- inventory:end -->`;
  if (!MARKERS.test(before)) throw Error('Missing inventory markers');
  return before.replace(MARKERS, () => table);
}
function main() {
  const rows = sourceFiles().flatMap(file => inventorySource(file, fs.readFileSync(file, 'utf8')));
  const before = fs.readFileSync(decision, 'utf8');
  const after = withTable(before, rows);
  if (process.argv.includes('--write')) fs.writeFileSync(decision, after);
  else if (before !== after) { console.error('Function inventory is stale: node verify/inventory.cjs --write'); process.exitCode = 1; }
  console.log(`${rows.length} executable functions, callbacks and effect blocks inventoried`);
}
module.exports = { inventorySource, sourceFiles, withTable, functionBoundaries, decision };
if (require.main === module) main();
