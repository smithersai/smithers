# Replay Smithers CI inputs

Open [the first build](https://factory.smithers.sh/smithers#smithers/repository/cold)
or [the failure](https://factory.smithers.sh/smithers#smithers/repository/direct).
This example follows five rules at a pinned Smithers commit. The Code tab
still browses the smaller smithers-factory project.

An agent used the local Factory MCP adapter to request two builds, change
the migration rule twice, and finally change the map direction. Each edit
names the revision it expects. Each build names the current edition.

| Host request | Change | Reuse | Observation |
| --- | --- | --- | --- |
| cold | Build the tracked recipe | 0 of 5 | 24 input paths across four targets |
| warm | Repeat without edits | 5 of 5 | CI checks all eight files again |
| direct | Follow direct imports only | 2 of 5 | The third rule misses twelve inputs and stops the build |
| repair | Follow helper imports again | 5 of 5 | Reuse the first result at a new revision |
| target | Index by test target | 4 of 5 | Only impact.mjs changes |

On **Direct imports** and [Index by test](https://factory.smithers.sh/smithers#smithers/repository/target),
**Files changed** compares the selected recipe with the recorded Git
recipe. Restoring the original rule removes that diff. **Run locally**
installs a pinned reviewer before checking out the recorded Git input.
The private link opens **Outputs → Files changed** for verification
against the real repository and optional Git patch download. A blocked
run needs a corrected rule and a passing build before export.

The host reconstructs four spans in three tracked PACKAGE.ts files and
compares the resulting Git tree with the original. CI checks those files and
the five generated outputs in a fresh workspace. Everything outside the
four spans comes from Git. This example measures reconstruction of those
declarations, not regeneration of all Smithers source code.

The browser runs the repository's generator over normalized literal import
edges and citations. It compares the resulting path sets with tracked
declarations and every output with the host's recorded byte length and
SHA-256. It never imports the generated JavaScript. The selector reads the
JSON in the generated map. The public page has no access to a local host,
human approval, credentials or running CI.

## Record again

Use the trusted host installation from the same Smithers checkout. From the
repository root, with Node 24+, npm and Git, use a new sibling directory.

```sh
git fetch origin main
node apps/mvp/scripts/factory/setup.mjs ../factory-host
node apps/factory-site/record-repository.mjs ../factory-host . 265e61f4465a6ba654eec54de512aba038ed566b > ../candidate.json
```

The commit must be available locally and reachable from origin/main. A
shallow clone may need more history. The recorder creates a temporary Git
repository with its own HEAD, index, journal and Flow cache. It reads the
original object store through a Git alternate. It never checks out or runs
the recorded commit's code. The trusted installed host runs the checks.

Inspect the candidate before publishing. Review the commit, public paths,
references, declarations and receipts. Timings vary. Edits include their time, so edition IDs
after an amendment can change across runs with identical output hashes.
A toolchain change can also affect reuse. For an intentional refresh,
copy the reviewed file into `apps/factory-site/recordings/smithers-repository.json`,
update this guide and the displayed scope where necessary, then run the
site checks from a workspace with the dependencies installed.

```sh
node --test apps/factory-site/repository-replay.test.mjs apps/factory-site/site.test.mjs
node apps/factory-site/build.mjs
```

For a private reproduction, download the recipe and use **Run locally**.
Only seed a fresh checkout. Existing journals retain their original stack.
Read [the collector guide](../mvp/docs/features/executable-factory.md)
for agent commands and the separate human review step.
