---
title: Scorers historical bug coverage
status: in-progress
area: agent/scorers
owner: Codex
updated: 2026-12-27
links: []
---

# Scorers history regression evidence

Run the new suites from `packages/smithers/agent/scorers`. For the optional negative replay, supply a directory containing the two original files `Checks.ts` and `Scorers.ts` from the parent of ec7740b0.

```sh
pnpm exec vitest run test/History*.test.ts --coverage.enabled=false
pnpm run verify:lean
node test/formal/replay-history.mjs /path/to/parent/src
```

The ordinary suite needs no theorem prover. The root Lean gate runs `pnpm run verify:lean` in `.github/scripts/ci/verify-lean.sh`. The root script recursively dispatches package proof commands. It checks proof dependencies and compares vectors emitted by Lean against the real scorers and database.

- **B** HistoryBoundaries: generated parser/prose/URL/forgery tests with negative controls.
- **S** HistorySemantics: schema/runtime differential, framing decoder, sampling, gates, UTF-8 prefix oracle.
- **I** HistoryPipeline.integration: real SQL public pipeline and 300 seeded operation-model comparisons (seeds 1, 0x5c0ae, 0xdeadbeef).
- **P** HistoryPerformance: actual correctness-checked adversarial operations with a 4s hang bound per operation (15s for PostgreSQL batches), no throughput claim.
- **F** HistoryProofBridge + formal/History.lean: seventeen quantified model lemmas; explicit proof runner compares 27 Lean severity triples, 100 fence-close transitions, 36 hunk vectors, 64 framing vectors and 20 replay/prune vectors to real production, including SQL. Models do not prove TS parsing, digest collision freedom, floating-point arithmetic, SQL or a provider.

## Historical traceability

The table includes provisional matches from commit subjects. The evidence below it identifies verified pre-fix failures and remaining gaps. A matching subject is insufficient to establish historical coverage.

| Full revision | Historical subject | Current evidence / remaining gap |
| --- | --- | --- |
| `ec7740b0f509574835c121719fd53dacb355351c` | 🐛 fix(scorers): handle quoted diff labels and Markdown text boundaries | B unit/generated; P repeated diff; F hunk/budget model only; real VCS output not executed |
| `161fb3f993a294e44d03aa7cbad5f31322cad136` | fix(ci,windows,macos): finish Windows filesystem 100%, fix Control/Targets/EngineStore/Harness/PlatformBun/MergeQueue/Sandbox/Scorers/Plugin/CLI CI failures | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `e335e62d69796d41486bbed7f61800e112c1faa3` | 🐛 fix(scorers): replace module mocks and verify scorer contracts | Existing unit contracts executed; I real SQL; P/F bounded/model evidence |
| `078c612e2b1c0e3bda6f3ecb046c583f6f317a15` | 🐛 fix(scorers): match literal markers and wrapped URLs | B unit/generated literals/URLs/Unicode; P malformed scans; no full lexical proof |
| `eb7567f983de5f77018a0ca7dd8e487711826b86` | 🐛 fix(scorers): normalize observations before returning scoring results | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `96bf9569bcc6c4ebe6cf51676d2568c30d58c525` | 🐛 fix(scorers): restart the PostgreSQL score id sequence after the 0003 and 0004 rebuilds | Existing Migrations/ScoreStore SQLite tests; PostgreSQL/live restart verification gap |
| `1357e91051550fe4b8990b14cbc79829520ca160` | 🐛 fix(scorers): refuse a forged verdict when the judge's own JSON is broken | B unit/generated malformed and forged JSON negatives; P bounded malformed scan; full parser proof open |
| `65877877e67a498fefe17c7cc31fdc6044949c37` | 🐛 fix(scorers): move scoring into caller-owned durable actions | I public batch pipeline; full DurableScoring recovery timed out; engine proof gap |
| `6ff2accee837f9d2ea20b37ae0c9498fea0792c3` | 📝 docs: package READMEs and docs link GitHub files, not retired <slug>.smithers.sh hosts (#3902) | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `ad22b85aabaa654ca072b3c4871781e2a29f5d5f` | 🐛 fix(scorers): count hunkless git entries in diff scorers | B unit/generated; P repeated diff; F hunk/budget model only; real VCS output not executed |
| `33ac120429e6e6a07defc2ac3050dae39fc84d11` | 🐛 fix(scorers): pass a mean gate that equals its threshold | S unit/generated; I persisted gate; P large gate; F severity/budget model and finite severity bridge |
| `c19bb224cb342462541d441be957610a45a32edb` | 🐛 fix(scorers): read rubric scores from own keys only | B unit/generated malformed and forged JSON negatives; P bounded malformed scan; full parser proof open |
| `f909ff6173978f6e2e2fe302d0ede354bb6b3ada` | 🐛 fix(scorers): ignore blank opener phrases and trim leakage markers | B unit/generated literals/URLs/Unicode; P malformed scans; no full lexical proof |
| `8675cd84e72a52a6475687f1cffc84ba6bfbcbf6` | 🔒 fix(scorers): match leakage markers as substrings and refuse forged rubric verdicts | B unit/generated malformed and forged JSON negatives; P bounded malformed scan; full parser proof open |
| `dab277bdd53a58116175919de4c5b9851335fa94` | 🐛 fix(scorers): Checks.includes matches whole words; `stem*` and `/regex/` entries | B unit/generated literals/URLs/Unicode; P malformed scans; no full lexical proof |
| `e1c4e215a233c8fe55efef8e74439858cd08444e` | 🐛 fix(triggers): record run outcomes truthfully, never hold a tick on a launch, and bound ledgers | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `db5274a29e8aa1595ebd3fbd46e9c4b7d5659706` | 🐛 fix(scorers): make the lossyPath non-enumerable check linear in key count | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `3d95a21bafc7222b03acb2d8efadb10340f5bc5a` | 📝 docs(scorers): state the public rc.0 release and pin the tables that prove it | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `3a9ce685b92f88f15659663729a99bbd61466703` | 🐛 fix(scorers): accept a scorer with its own typed failure at the binding | Existing Binding.test.ts executed; compile-time check pending |
| `1f0b6c35c581e20b34c560e1108135c5e284f1d3` | 🐛 fix(scorers): decide combine precedence by tag and attribute per-case breaches | S unit/generated; I persisted gate; P large gate; F severity/budget model and finite severity bridge |
| `e08345bc71b345b51c23097fecf622b3ebf91b67` | 📝 docs(scorers): correct paired sampling guidance | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `6791c387e15feeb9a80999c897b83a59eb70c07b` | 🐛 fix(scorers): enforce declaration-only scorer construction | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `ac24644f050bb49e74192ee2a6c5b58f1d1e9639` | 🐛 fix(scorers): bootstrap standalone score databases for restart | Existing Migrations/ScoreStore SQLite tests; PostgreSQL/live restart verification gap |
| `ebeee71bdd82cc5ae5cef49e9ff7f88bee916ac9` | 🐛 fix(scorers): isolate queued jobs and attribute lost observations | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `eae9041327a23ee715faf4ea4407f91b1fe6b14d` | 🐛 fix(scorers): redact credentials out of durable score reasons and metadata | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `401975aed1aed61c1a2fc8837c9282958a591c62` | 🐛 fix(scorers): export every migration as the named `migration` binding | Existing Migrations/ScoreStore SQLite tests; PostgreSQL/live restart verification gap |
| `5b14851988daae601e07c1fc0b00d9b8ee6fe135` | 🐛 fix(scorers): require failure codes and give observation paging a durable cursor | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `d70af676fb46dde1dda9d02916b6cee6f28a9003` | 🐛 fix(scorers): give observation paging a real cursor and refuse lossy identity | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `72992feebad922fba0eb788a351a15fce818c519` | 🐛 fix(scorers): make sampling decisions and durable keys unambiguous | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `0979a2b74842bdfa58e4ebbfd82e32da70d41755` | 🐛 fix(scorers): name the cause in an inconclusive observation | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `803eb6b6c12158e6afb4559ea1189ba66a3d391d` | fix(scorers): catch node statuses matched against engine states (#1460) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `00cdb1cadd73edc1af91746f5442dded44c8bb0c` | 📝 docs(scorers): fix public import example | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `87d5ac49e3df5226b5c61b61b911257353473e6e` | 🐛 fix(scorers): require proven infra failures | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `d58e17581c62d3eaec702598b0240d1ec11878cb` | 🐛 fix(scorers): replay migrated result identities | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `3259f53296442cd935ff23a4d230ceed88cb8180` | 🐛 fix: 🐛 scorers: [medium] non-idempotent scorer rows double-count aggregates after rewind/retry | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `3135ccb851c5e063631c5dae4a8ce44f974c1b6c` | 🐛 fix(scorers): keep string delimiters in the compliance masker | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `2f83567bc39d499f4b0b6e7f2961ef4eb2ac06ac` | 🛡️ fix(scorers): enforce workflow UI import provenance and lexical bindings | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `83597c923da5dd322762cdd363b5a2631a07a757` | 🐛 fix(scorers): isolate renamed scorer aggregates | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `0fa4926cb5662042b4b79b4e0ef82d54a747610f` | 🐛 fix(scorers): neutral cost-weight fallback in estimateAccuracyScorer | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `2f7a246e431e030d2f3d334e04f5fbe04ea5d485` | 🐛 fix(review): correct Anthropic token prices | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `36434bd0f052de2a479464a63be4267e91008756` | 🐛 fix(scorers): restore replay-stable sampling seed | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `b1ba94bff39162b49369585f3d1e897f0775216e` | 🐛 fix(scorers): medium] Delegation scorer: empty {events:[]} payload doesn't fall back to context | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `63eda9f3c2f11cd62a32d036c10e815d5e9f98dc` | 🐛 fix(scorers): emitScorerEvent bare-bus fallback dies on a throwing bus.emit, aborting scoring despite its co | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `65a6ffb24179e3a7bc6f28f74169fc383f88e598` | ✨ feat(evals): gateway extension + eval-suite-run workflow (server half of multi #77) (#1286) | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `eeb89bb2e0f16c2e8342e9a3dbf6e8abeea2d6a3` | 🐛 fix(scorers): export ModelPrice type | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `4e8e349d2f90cff837d31cc3464a689fae11e792` | 🐛 fix(components): run scorers get real inputs; chunk reviews + probe edits act | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `c886c25de197a4b69349e5aaf18dfc883f1f1d81` | 🐛 fix(scorers): clamp/validate scores and make ratio sampling replay-deterministic | S unit/generated; I persistence keys; P wide objects; F structured frame model only (not JS/digest proof) |
| `a1637019f4f654f508152c9a3953421b3e7154bc` | 🐛 fix(scorers): emit scorer events through the durable event stream | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `99d918d4a6cd904f23ffc6e09015559db097c9d5` | 🐛 fix(scorers): bind aggregate score query filters (#437) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `f3f9009fda46087825e84dd44228d8a8dad68b77` | 🐛 fix(scorers): persist scorer context and ground truth (#430) | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `fb4c1d42363ddcf1373c962b8fc3f3cac7fd8237` | 🐛 fix(scorers): pass task context to live scorers (#426) | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `468cd25be3e31f7da609752e93a51b8028220cc2` | 🐛 fix(scorers): handle non-object judge JSON (#378) | B unit/generated malformed and forged JSON negatives; P bounded malformed scan; full parser proof open |
| `52464211fcc3b9c055bce17e3fe908a09fe55618` | 🐛 fix(scorers): type smithersScorers declaration (#349) | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `94ada2599897a98cd527b52304c4ea0bdc1b5463` | 🐛 fix(scorers): correct eval-writer scorer API examples (#334) | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `75a8a15eba325052839cedf4eae4a599a5e0c623` | fix(scorers): robustly parse judge JSON so a brace in the reason no longer scores 0 (#169) | B unit/generated malformed and forged JSON negatives; P bounded malformed scan; full parser proof open |
| `887001cf89e74df137bdd4201afdec8ad2a08b7e` | ✅ test(scorers): discover both quickstarts on case-insensitive filesystems | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `fb3d35511a63e3678d07e7f581cd61a6b8493778` | 📝 docs(scorers): quickstart gains a VibeLang tab its docs check compiles and runs | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `2c4f278232825721bb67127ec56721a552acf6ac` | ✅ test(scorers): the package exports test reads a migrated module as a source module | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `ebc52d64ce10e38759a121fc6c122fa828b223a4` | test(scorers): produce executable mode diffs through the index (#4102) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `3815d701a330259231fc72ebdb760be722c5df01` | ✅ test(scorers): count hunkless git diffs in the integration test | B unit/generated; P repeated diff; F hunk/budget model only; real VCS output not executed |
| `bb3decff92878c61f6b28a11958d9b9e7f2593de` | 📝 docs(scorers): record the rc.2 and rc.3 release sections in the changelog (#3764) | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `6206478214751eac94dccb08c04b8c9147ea5ae5` | ✨ feat(scorers): grade sandbox tests and bounded unified diffs (#1849) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `e458259f43eac452840d80e9907d47c63d87b890` | 🧪 test(scorers): preserve schema failures from the real score store (#3190) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `c81936224d1f08563a71904dae91a4f671f75994` | 📝 docs(scorers): sync the site pages for whole-word Checks.includes | B unit/generated literals/URLs/Unicode; P malformed scans; no full lexical proof |
| `abf5d626ee1d05c7a01093ba38c6a95d0960f0ec` | ✨ feat(scorers): text and action checks, and a model-agnostic rubric judge (#1849) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `f2fe86bfaf3401101bd989afb88446b7d1b4f1d3` | 📝 docs: resync scorers and triggers docs | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `72125ccf3a0b2017d33a6b9dcf50cfa06e9ed5f9` | ✅ test(scorers): pin per-case gating to one pass over the samples | S unit/generated; I persisted gate; P large gate; F severity/budget model and finite severity bridge |
| `de18dfa439b3c3316ad36fd878a2c19a114b0af9` | ♻️ refactor(scorers): give the migrations aggregator its own named module | Existing Migrations/ScoreStore SQLite tests; PostgreSQL/live restart verification gap |
| `c6f4ac358817f02c49ef403988022bdf39623af0` | ♻️ refactor(scorers): construct services through their context classes | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `12ea24d9cf463901834fde83710a87d548871433` | ✅ test(scorers): pin scoped score reads, reason constraints, and the failure-code vocabulary | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `d53b488935ffaa04977117b82b32b082e1a6f137` | ✨ feat(scorers): add score gates and evaluation contracts | S unit/generated; I persisted gate; P large gate; F severity/budget model and finite severity bridge |
| `776b89be635189cc665dfb6512fd9c8babb59855` | 🔧 chore(scorers): seal the migrations subpath from the published exports | Existing Migrations/ScoreStore SQLite tests; PostgreSQL/live restart verification gap |
| `7249ccefb2a8368053220836a7f851012cdc890a` | 📝 docs(scorers): colocate the API surface and the durability contract | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `fd8b29ae43f4f2c9cf562608c7573cf816b2add5` | ✅ test(scorers): expect replay upserts to replace scores | I real SQL + seeded model; existing ScoreStore/ScoringPersistence; no SQL proof or live backend |
| `f7e7b9ec71cac6250896427f744379460c1157a5` | ✨ feat(scorers): price claude-opus-5 ($5/$25, same as Opus 4.8) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `3d5569a3ac4bb8fdb70683afa2e75d8d764ae404` | ✨ feat(scorers): side-effect compliance scorer + static workflow analysis | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `193275da1d5a7d37a467c9dea58c5da8617f572a` | 🔧 chore(deps): time-travel gains driver+react-reconciler; scorers ships typescript for fixture analysis | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `436a3b1a23b132c0d733afc0bfe178778c387bae` | ✅ test(scorers): cover pricing and judge parsing | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `3e8033b2004802fe86ab7c26172a5af408f8dfbe` | ✨ feat(scorers): centralize model token prices and cost estimator | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `2a94e790a4f6709a85c11ced9b3b7a413144774c` | ♻️ refactor(scorers): stylistic cleanup + folder READMEs | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `7e9f3311d3184b19ae5c10d1595847fec72418dc` | ✨ feat(scorers): delegation scorers + weighted run aggregation | Retired or moved API: historical source/owner validation required; no current equivalent coverage claimed |
| `6740791103c75d972308078ec23e215c1026db5a` | 🔥 chore(scorers): delete dead react-types.ts | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `1bd57b9fae02c8e7ef96bf034faa0b777db4f581` | ♻️ refactor(scorers): collapse create-scorer/builtins barrel shims (0053) | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `9c79d4cff7068ef25474ca0dc4e4e81baff802d8` | 📝 docs(scorers): document result types | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `759ee534b54ab370444019ce481c0d76723bb012` | 📝 docs(scorers): align judge config types | Docs/export provenance; standalone docs/VibeLang checks not yet established |
| `123a4a9fa51778331ea27d427f7dfd44d8dea0f7` | refactor(types): tighten openapi + scorers + graph + react-reconciler + sandbox public surfaces | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `0cd477049c682c6d831829398a0d2cc7fc9ba6c0` | 🔄 scorers: migrate to JS with type-only TS stubs | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `8584511f4fce6d02b478871ea0ae09680bd315f1` | 🧪 test(scorers): update 1 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `1341579a65d306b1b836003c8a949cf198e7bf52` | 🔧 chore(scorers): update 1 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `8e48a463ff1e2a5e44f326316351d54c4f0abefe` | 🔧 chore(scorers): update 2 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `f99565934ee1df7370706d76ce32085c84de9ff4` | 🔧 chore(scorers): update 1 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `8bcd5e1b6648ba080915ec73bd6c2143185978b2` | 🔧 chore(scorers): update 4 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `c346df61f5177ddbb61f409ee997dc87d7b76569` | 🔧 chore(scorers): update 1 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `f96085da795f3e9d0be601630abfda3a128c80fc` | 🔧 chore(scorers): update 1 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `ac1e6f4e140990b95b55b3b79f4a052eb9920be2` | ✨ feat(scorers): add 9 files, update 2 files | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `18586e3b08a5a9bd796b2f2d67f8bada68e0ae08` | 📦 refactor(scorers): extract @smithers/scorers package | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `575f064871f7c836dc950369e588e310b8e79667` | feat(scorers): ✨ add scorer module for workflow evaluation | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `c739f19d6b839a54cb21aee3e1ec264cdbacb62c` | test(scorers): ✅ add scorer metrics and schema tests | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `3787b31603e563bd92b217372fd37b404eb6a4de` | refactor(core): ♻️ update db, DOM, effect, scorers, and tools | Unclassified provenance or cross-owner change; historical patch required for attribution |
| `3eb4bd705c687e2c551b4b6a71148d0496e5de4b` | test(scorers): ✅ add scorer tests | Unclassified provenance or cross-owner change; historical patch required for attribution |

## Confirmed negatives and persistence

- `ec7740b0f509574835c121719fd53dacb355351c`: HistoryEc7740 has four independent current-production regressions; all four fail on actual supplied parent Checks.ts/Scorers.ts in disposable copies. Covers quoted timestamp labels, explicit typographic patterns and RegExp state, fence closing constraints, and typographic question punctuation. HistoryPipeline now carries accepted/broken siblings through public scorers, real SQL and gates. Performance scans 1k/4k/16k misleading fence candidates. Formal scope: three quantified fence-close specification lemmas and 100 finite transitions; no whole-parser proof.
- `3259f53296442cd935ff23a4d230ceed88cb8180`, `72992feebad922fba0eb788a351a15fce818c519`: HistoryDurability tests SQLite file close/reopen, recomputation on duplicate replay, 24 competing jobs, and real SQLite and PostgreSQL insert failure after claim creation with rollback and retry. HistoryProofBridge checks first-commit retention and strict prune/claim expiration against twenty Lean vectors; five quantified claim-model lemmas assume atomic commit. Increasing 32/128/512-job SQL insert/replay performance batches preserve aggregates and scrubbed payloads. SQL atomicity is exercised, not proved.
- `65877877e67a498fefe17c7cc31fdc6044949c37`: interrupted real batch does not claim a job and later retry persists. Full durable flow engine recovery remains unestablished.
- `eae9041327a23ee715faf4ea4407f91b1fe6b14d`, `eb7567f983de5f77018a0ca7dd8e487711826b86`: HistoryRedaction adds 256 generated Unicode/redaction-boundary jobs with reversed replay, returned/stored equality, safe-content controls, nested metadata, byte bounds and exact aggregates. Invalid direct writes leave identity reusable; invalid batch results instead persist an attributed inconclusive observation. Duplicate failure output is scrubbed without replacing a stored success. Redaction security is not formally proved.
- `0979a2b74842bdfa58e4ebbfd82e32da70d41755`: hostile cause coercion stays attributed and does not kill healthy siblings.

Current first-commit semantics are tested explicitly. Retired upsert replacement provenance `fd8b29ae43f4f2c9cf562608c7573cf816b2add5` is not declared equivalent or covered by those tests; its source and policy transition remain requested. Only ec7740 has source-accurate historical negative replay so far.

Remaining gaps include full-engine durable recovery, PostgreSQL sequence restart, and retired pricing, queue, delegation and context storage behavior. The Lean proofs apply to the models under their stated assumptions. The implementation comparisons cover the emitted vectors.
