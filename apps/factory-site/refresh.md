# Review an upstream refresh

The [Smithers review](refresh-smithers.json) and [TEVM review](refresh-tevm.json) record the verified time, old and new factory revisions, changed path count, comparison link, manifest and recording digests, and previous public evidence. Open any `previousProof` link at its pinned Smithers commit to recover the exact older recording, tree and license. The report covers the two bundled profiles only.

## Check a candidate without running it

Use Node 24 with the Smithers workspace dependencies installed. Run from `apps/factory-site` on the reviewed Smithers commit whose recordings are currently published. The checker reads the baseline from Git `HEAD`. Use a full clone of the relevant public factory with canonical GitHub `origin`.

1. On an upstream push, fetch the candidate and review the full revision, diff and license. Check the commit identity through the trusted repository. Use an explicit 40-character SHA.
2. Obtain two public `explorer.json` exports from independently reviewed builds at that exact SHA. The exporter has no revision field. The reviewer must establish which revision ran and confirm the two runs were independent. Use the [public recording procedure](README.md#refresh-the-public-recordings) in isolated workspaces after the code review. Keep raw logs, reports and credentials out of the public site.
3. Verify the candidate against the existing public recording. The sample below uses the paths of two separately produced exports and a fresh report path outside the checkout.

```sh
git -C "$FACTORY" fetch origin main
node refresh.mjs smithers "$FACTORY" "$REVIEWED_SHA" "$FIRST_EXPORT" "$SECOND_EXPORT" "$NEW_REPORT"
```

For TEVM substitute `tevm` for `smithers`. A passing check prints `26 outputs match` and writes a private JSON report with exclusive creation. The checker verifies canonical origin, fetched tip, ancestry from the recorded revision, manifest digest, license, both profiles, checks, demos, keys, paths and committed output bytes. It compares the two exports byte for byte with the baseline. It reads Git objects and supplied files only. It never installs dependencies from the candidate, executes candidate scripts, uploads files, edits pins or deploys.

The check deliberately rejects a change in output, metadata or formatting. Inspect any new product behavior and review changes to the public contract and its tests separately. A passed check establishes byte parity. It cannot prove that an upstream build ran or that unrecorded behavior still works.

## Publish after review

Have a maintainer review the report. Confirm the tip still matches the reviewed SHA. Keep the old proof URLs pinned. For an approved byte-identical refresh, update `releases` in `explorer.mjs`, use `snapshot.mjs` to regenerate the tree for that pin, and include the reviewed report as `refresh-smithers.json` or `refresh-tevm.json`. Review every changed public file. Preserve the previous release in Git history.

```sh
node --test refresh.test.mjs site.test.mjs discovery.test.mjs
```

Follow the [site build and routing instructions](README.md#build-the-site). After release, open the public project, check its recorded revision and run **Check hashes**. Compare the displayed revision with the reviewed commit. Keep the previous release live on any failed candidate check.
