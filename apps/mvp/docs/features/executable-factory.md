# Run the Factory change stack

**Git records how you built it. Mythical history is how you’d build it again, knowing what you know now.** It is an editable stack of rules. You can simplify those rules as you learn more and run them to see if they still produce the same files. Edits create revisions. Restoring an old rule creates another revision. Git and previous build evidence remain intact.

Consider an isolated test that fails because some files are missing. You could save the list of missing files. When the test changes, that list will need another edit. Instead, keep the rule that explains the list. Follow each import, then follow the imports in those helpers. An agent can apply the same rule to the next change. Independent checks catch a rule that is too narrow or too broad.


## Try a recorded Smithers build

Open [Smithers repo](https://factory.smithers.sh/smithers#smithers/repository/cold).
Pick a file under **Which test runs if this file changes?** The map covers
four test targets at the linked commit. Each rule links back to its
declaration and the original fix where available.

**Run unchanged** shows the second host run. All five outputs came from
the Flow cache and CI ran again. **Try direct imports** loses twelve files
that helpers read. **Follow helper imports** restores them. **Index by test
instead** changes one output and leaves four reusable. Select a rule on
the left to inspect its revision, output and input hash.

**Output .tar** contains the five files, stack, receipt and instructions.
**Recipe** works on the failed run too. Use **Run locally** in a new
directory to repeat the check in a Git checkout and open the reviewer.
The downloaded stack starts a new journal at revision one. The receipt
preserves the revision numbers and cache observations from the original
host. A fresh run will have different timings and may have different cache
hits. The browser doesn't contact a reviewer or write to Git.

## Turn feedback into repeatable checks

Open **Issues → Suggest behavior** to try a setting and share an example. A maintainer can review it in **Changes → Workspace tools**, promote it to a proposal and protect the accepted behavior during future rewrites. [Workspace tools](../../../factory-site/workspace.md) covers local storage, evidence, the CLI and the MCP adapter. The browser keeps a personal workspace. The local runner shares SQLite state across authorized clients.

## Make a change from Code

Open [Smithers Changes](https://factory.smithers.sh/smithers#smithers/workshop) or [TEVM Changes](https://factory.smithers.sh/tevm#tevm/workshop). A personal branch starts from the published example. It does not change GitHub or a shared release.

1. Enter a report or decision. Open **Issues** to select a public GitHub report, or link one by number. Set **Maximum workers** to 2. Preview the affected files.
2. Rebuild. The default graph previously allowed a request for 64 workers. It now peaks at 2. The serial graph stays at 1. Inspect the entry point, settings, contract and regression test in the diff. Download the changed workspaces to keep the files.
3. Accept the rule after reviewing it. Make a second change to set **Default workers** to 1. Both profiles run again. **Step history & reuse** distinguishes actual baseline reuse from new checks. Durations are individual observations. Faster timings alone do not establish an improvement.
4. In **Mythical history**, combine both rules. A behavior-preserving rewrite must produce identical output bytes. You can split a compound rule, move an independent rule up, or remove a redundant one. Prefix checks run on intermediate builds. The original decisions stay linked. An A → B → A change displays its competing decisions. Accepting supersedes earlier requirements and makes pending proposals on the old base stale.
5. **Decisions & restore** creates a new proposal for an earlier version. **Save recipe** exports the accepted decisions and expected output digests. Version this JSON alongside your project. **Open recipe** replays the recipe into an empty browser branch. Keep a copy before clearing site data or switching generator revisions.

TEVM supports chain ID and blocks per mine. The two example generators accept bounded settings. Browser checks run precompiled clients, using an in-memory Smithers journal. The local runner also executes the written test files, including the new regression, in fresh directories with Node filesystem permissions. It strips erasable types in the Effect entry point and uses bundled Effect APIs. Use the original factory for a full VibeLang compile.

### Give an agent the same branch

Choose **Download runner** in Changes. Inspect the script and run it with Node 24.22 or newer. Use a separate private `FACTORY_HOME` for each fork. Skip adoption for a new project. The default store is `~/.smithers/workshop/factory.sqlite`.

```sh
node smithers-factory.mjs adopt smithers-recipe.json
node smithers-factory.mjs serve
```

Open the private URL in the terminal. Keep this tab open. In another terminal use the same runner and storage directory.

```sh
node smithers-factory.mjs status
node smithers-factory.mjs propose ceiling 2 "Keep two jobs in flight"
node smithers-factory.mjs review RUN_ID
node smithers-factory.mjs recipe > branch.json
node smithers-factory.mjs rebuild > profiles.json
```

Configure a stdio MCP server with command `node` and arguments `["/absolute/path/to/smithers-factory.mjs", "mcp"]`. The Changes page supplies the configuration for either project. Ask the agent to read `factory_status`, call `factory_propose` with the exact base, key, value, reason and optional issue number, then return the review link. A second client can read `factory_review` with the same key. Paste the link in the unlocked tab. Confirm the output there. Browser and Node stores share no automatic sync. A recipe transfers accepted decisions and reruns verification.

Open **Assign a workflow** to use the standard procedure or an accepted trace of up to 32 steps from Workflows. Assign each step to a client and review the procedure with the change. The recipe includes only action names and roles. Set `FACTORY_AGENT` to the chosen label in each client. Ask the client to read `factory_next`, perform its assigned task and record a short summary with `factory_report`. Refresh the local page to see progress. Roles are coordination labels. They do not authenticate providers or prove the work happened. No agents launch automatically.

A run receipt includes host-specific timings and identifiers. The output digest is portable across hosts. A Node failure or a skipped regression prevents acceptance. A restore adds a new decision and resets the active rules and procedure to the chosen version.

The local runner needs no account or model. To compare an existing authorized Cloud session, set `FACTORY_WORKSPACE` and `FACTORY_TOKEN` on the server process only, then choose **Compare in Cloud**. The command sends the product and numeric settings. It checks the public engine digest before running and compares output hashes and check results. The session's existing time and payment limits apply. No sessions are started, extended or stopped by this command.

See [private workflow discovery](../../../../apps/factory-site/discovery.md), [branch handoff](../../../../apps/factory-site/continuation.md) and [public refresh checks](../../../../apps/factory-site/refresh.md). The product-specific examples are separate from the general Git-backed collector below.

## Find your way around

- **Code** opens the pinned Git snapshot. Open a directory, select a tracked file or press **t** to search paths. Source previews link back to rules that name the file as an input or witness. Browser history and reload preserve the selected path and tab. The local branch name or a matching main ref labels the snapshot. The commit ID identifies the exact input.
- On **Code**, collapse the illustrated introduction with the chevron to make more room for files. The browser remembers this layout when local storage is available. **Mythical history** always shows the full introduction. In the **Factory** sidebar, select a stage to inspect what it does and open a recent run.
- **Issues** and **Pull requests** open the original GitHub project when its remote is recognized. The local **Reviews** queue applies to Factory outputs.
- **Mythical history** shows the rules in dependency order. Switch to **Git commits** to see the last 50 first-parent commits. Directory rows show the latest touch found in up to 1,000 local first-parent commits. Shallow boundaries and older changes can leave that column empty.
- The initial appearance follows your system. Use the sun or moon in the header to switch appearances. The browser remembers your choice for this local address when storage is available. The skyline changes with the theme. Build status always appears separately as text.
- **Actions** keeps the run log. **Factory** shows the execution graph. **Outputs** shows generated files and the comparison with the original tree. **Agents** shows revisions and runs from the CLI and MCP.
- On the command line, use `browse [PATH]` and `find TEXT` with the installed host. The browser and CLI both read committed Git objects. No working files, symlink targets or credentials from remote URLs are returned. Text previews are limited to 512 KiB. Language percentages use the byte counts of recognized source extensions in the snapshot.

## Start on Smithers

Use a trusted checkout of Smithers, Git, Node 26 and npm. From the repository root, install the collector in a new directory outside the checkout. This copies the host, flow and browser assets and installs pinned public Smithers packages separately from the monorepo.

```sh
node apps/mvp/scripts/factory/setup.mjs ../factory-host
node ../factory-host/factory.mjs build
node ../factory-host/factory.mjs serve
```

Open the private review link printed in your terminal. It binds the current tab to the running reviewer session. The plain address `http://127.0.0.1:4147` can edit and build, but cannot accept revisions. Restarting the server rotates the review link. Use `--port` to choose another port.

1. Open **Code → Commits** to see Git history. Switch to **Mythical history** and open **Resolve migration validators**. Inspect its source paths, linked fix and acceptance criteria.
2. Amend `collect transitive` to `collect direct`, save and rebuild. At the original Smithers revision, direct imports miss 12 files. Open the failed run for the missing paths.
3. Expand the original revision, restore it, and rebuild. Choose **Compare two builds** on the Code tab to inspect the missing paths. It appears after a direct-import failure and a later passing transitive revision on the same commit and toolchain. A matching input packet can reuse its file. The checks still run. Open **Generate the CI impact map → Output** for the JavaScript module.
4. Review each output and its checks. Accept revisions individually, then open **Outputs → Export stack**. A new revision, changed parent evidence, changed Git commit or different toolchain invalidates affected approvals.

The four input recipes cover replay documentation, customer onboarding fixtures, migration validators and registry changelog citations. They compare generated input sets with independent sections of checked-in package declarations. The fifth recipe turns the results into a JavaScript lookup table. An upstream change to those declarations can break the check. Revisit the rule or declaration boundaries in that case.

## What runs

- `.smithers/flows/factory/stack.json` seeds a worktree once. Use `--repo PATH` to target another trusted Git checkout and optionally `--stack PATH` on first use. Start with no changes if neither manifest exists. To replay another manifest independently use another Git worktree.
- **New change** accepts a literal file template, optional required text and references like `{{impact}}` to earlier outputs. CLI and MCP specs start with `emit` and a newline. Choose another **Kind** to record which files a target reads, directly or through helper imports. The CLI and MCP take every rule: `collect direct` follows imports in the sources, `collect transitive` also follows imports through helpers, and `collect citations` follows documented paths. Each takes `sources` separated by commas, an optional `scope` directory and the `target` that reads the files. Add `witness`, `start` and `end` together to compare the result with a declaration in a tracked file. `index by path` and `index by target` combine the collectors listed in `needs`.
- Each step says why it was reused or ran again: `Same inputs as run first`, `src/dep.ts changed since run second` or `The rule changed, src/deep.ts added since run direct`. **Output** shows this as well. The CLI and MCP runs projection returns it as `why`, with every changed path in `changed`.
- **Collect inputs** follows exact tracked paths in scope. It reads relative imports and re-exports, including types and literal `import()` calls. It also follows literal assets in `new URL("data.json", import.meta.url)` and `join(import.meta.dirname, "fixtures", "case.json")`. Comments, example strings and computed paths add no inputs. Use explicit filenames and extensions. The collector reads JavaScript and TypeScript syntax, including compatible `.vibe` files. Unsupported syntax stops collection and identifies the source file.
- Smithers Flows runs the data-only `factory/Produce` action. A fresh Smithers CI workspace checks `//:verify` with target caching disabled. It checks file integrity, nonempty bytes, required text, JSON parsing, JavaScript syntax and erasable TypeScript syntax as applicable. JSX is unsupported. Other extensions are text. Generated code never runs in this gate. A passing build says nothing about the rest of the repository's test suite.
- Local limits are 64 ordered recipes, 512 KiB per file and 128 source paths per recipe. The reviewer sees the current output. The run snapshot preserves its exact recipes, files, check outcomes, timing and digests. `status` includes the last 60 runs. `run REQUEST` looks up any stored request.
- The worktree Git directory contains `smithers-factory/factory.db` for journal entries, revisions, reviews and runs, and `engine.db` for the Flows runtime. A host exit during a run leaves evidence the next process marks failed. Start a new request to recover using eligible cached results.

## Reproduce the tracked declarations

Open **Outputs → Compare tree IDs** after a successful Smithers build. In **Output**, each of the four collectors shows the exact TypeScript it generated. **Actions** retains the comparison at the tested commit. The CLI and the MCP runs projection return the same `proof` record.

A collector can opt into exact reconstruction with `declaration` set to `paths` for the nested literal arrays in the CI package, or `files` for the top-level `Smithers.file` lists. Each uses a fixed comma convention. Set `indent` to 2–32 spaces and use `wrapper` for a qualified function name such as `S.file` with the files style. Closing brackets use two spaces less indentation for that style. The renderer takes only formatting options, the destination path and the computed path list. It does not receive the expected block. The assembler removes the spans between the configured markers, preserves unmanaged text and inserts the generated blocks together. Overlap, formatting drift and even a single differing byte fail verification.

Factory computes Git blob IDs for the assembled sources, removes their entries from a temporary index of the pinned tree and inserts the recomputed IDs with the original modes. It stores candidate blobs in a temporary object directory and compares the resulting tree ID to Git and includes the complete reconstructed sources in the fresh syntax and integrity check. On mismatch the run records both IDs and identifies each affected block with its first differing line. Temporary objects disappear after the comparison. Four blocks across three tracked files are generated. Other source bytes come from the base commit. A matching tree measures reproduction of these blocks. It does not measure the ability to predict a new product requirement or run every package test. The separate generated impact map is outside this comparison.

The stack seeds a worktree once. To try new declaration rules from a newer checkout without disturbing an older local stack, start with a fresh worktree.

## Review a Git patch

In a local Smithers checkout, edit **Generate the CI impact map** from
`index by path` to `index by target`. Run the factory. Open **Outputs →
Files changed** with the private link. The default patch changes one
line in `.smithers/flows/factory/stack.json`. Choose **Recipe + outputs**
to include the resulting files under `factory-output/`. Files already in
Git with matching content drop out of the diff. A recipe that already
matches Git produces no recipe patch.

Review pending revisions in **Reviews**. Accept each checked output in
the local workspace. Reopen **Files changed** to download the patch.
Factory applies the patch in a temporary index and compares the resulting
tree with the proposed tree. It checks the edition, run and patch digest
again when you download. After you land a patch, continue with the next
change in the same workspace. If someone else changes the tracked recipe,
Factory refuses to replace it and asks for a fresh checkout. A changed Git
base requires a new run.

```sh
node ../factory-host/factory.mjs diff > ../review.json
node ../factory-host/factory.mjs patch > ../factory.patch
```

Use `--with-outputs` on both commands to include generated files. The
JSON includes the base, tree ID, SHA-256 digest, file counts and a preview
of up to 200 lines or 32,768 characters per file. The CLI emits only patch
bytes on standard output for a successful `patch`. In a separate, clean
checkout at the exact base, compare the last command's result with
`tree` in the JSON before committing.

```sh
git apply --check ../factory.patch
git apply --index ../factory.patch
git write-tree
```

The stdio tool `factory__proposal` and CLI `factory/proposal` report the
current edition, build request, verification state, revision digests and
pending reviews. Neither can approve a change. The private local server
does not open a pull request or push to a remote.

## Export

```sh
node ../factory-host/factory.mjs export ../accepted
node ../factory-host/factory.mjs tree
```

`export` requires a new directory. It writes `files/`, the portable `stack.json` and `evidence.json`. Reproduced source files are written under `reconstructed/` after another comparison. `tree` builds a Git tree object from the pinned commit, the manifest at `.smithers/flows/factory/stack.json` and the accepted files under `factory-output/`. Compare it with `git diff HEAD TREE_ID`. It leaves the index, working files and branches alone. When a repository has no changes in its stack, `tree` returns the untouched base tree. An unreferenced tree is subject to Git garbage collection. The rest of the repository comes from Git.

## Connect an agent

Choose **Connect agent** and copy the stdio configuration into your MCP client. The CLI, browser and stdio server use the same Smithers App Core catalog. The inspector calls the live MCP adapter. Use the same worktree for all clients.

```sh
node ../factory-host/factory.mjs factory/changes --key migration
node ../factory-host/factory.mjs factory/repository
node ../factory-host/factory.mjs mcp
```

Use `factory__repository` for the current edition, `factory__changes` for the recipe and revision, and `factory__amend` with a string revision. Read the new edition before `factory__rebuild`. Supply a unique request key. Read `factory__runs` with that key and `factory__artifacts` with the change ID. The same request key represents one build. Only a reviewer can accept the exact checked output through the host strip.

This is a single-user collector. Keep the review link private. Processes with access to your terminal, browser profile or writable Git directory share the local trust boundary. Do not proxy the server onto a network or give an untrusted agent shell access. Give it only the MCP transport. The collector never sends repository data to a model.

## Hosted Factory

`node ../factory-host/factory.mjs feed` prints a [repository feed](feeds.md) payload. A configured collector can post it to the repository's feeds endpoint. The new `factory-stack` document is maintainer-only. It contains the commit, edition, run metrics and change metadata, excluding recipe bodies and generated content. **Factory → Now** draws that snapshot alongside any existing collector. Posting is explicit. The hosted view cannot read local Git files or accept a local revision.

## Verify

With the collector installed, install Playwright 1.66.0 in its installation directory and its Chromium browser. With jj available, run the following from a clean Smithers checkout. The browser test uses its own detached worktree and tests the checked-in Smithers example.

```sh
node --test --test-concurrency=1 ../factory-host/apps/mvp/scripts/factory/*.test.mjs
```

To check a rule, a workflow and CI together, run the [one change journey](../../scripts/factory/journey.test.mjs) from the checkout. It captures a helper-import rule in a scratch repository, edits a Flows workflow that has custom code, and checks which targets Smithers CI reuses. Then it repeats the change with a different helper.

```sh
FACTORY_ROOT=../factory-host node --test apps/mvp/scripts/factory/journey.test.mjs
```

The plugin's view-model assertions live in `plugins/factory/src/model.test.ts`.
