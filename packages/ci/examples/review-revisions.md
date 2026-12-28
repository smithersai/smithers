# Review the next revision

Try this source-only experiment from a trusted checkout with Git and Node.js
22.19 or later. It needs no dependencies. Pass the commit a reviewer actually
approved and the commit you want reviewed. The example below compares the last
two commits in this checkout. It assumes the parent was the approved revision.

```sh
node packages/ci/examples/review-revisions.mjs --approved HEAD^ --head HEAD
```

To examine a different project, run the script by absolute path from that
project. It reads the two committed trees directly, including on rebased
branches. The output lists added, modified, deleted and type-changed paths.
Moves have both a deleted and an added path. Use the printed Git command to
review the patch. A dirty checkout stays untouched.

## Show what a previous check covered

Supply a trusted JSON file of prior results. For example, if the named checks
actually passed at the approved revision, record their full Git commit ID and
declared inputs like this.

```json
{
  "revision": "0123456789abcdef0123456789abcdef01234567",
  "checks": [
    { "name": "unit", "result": "passed", "inputs": ["src", "test", "package.json"] },
    { "name": "docs", "result": "passed", "inputs": ["docs"] }
  ]
}
```

```sh
node packages/ci/examples/review-revisions.mjs --approved HEAD^ --head HEAD --evidence prior.json --json
```

For an edit to `src/item.ts`, expect `unit` to need a recheck. If the declared
`docs` directory is unchanged, the report can show the previous pass in that
scope. Use exact tracked files or directory names from the repository root
without globs or trailing slashes. A missing input, an unknown result, a
different revision, or changes to shared workflows and key root manifests
prompt another check. `uncovered` lists changes outside the supplied scopes.

These are user-supplied observations. The script cannot verify an approval,
the results, completeness of dependencies, or runner and environment parity.
It never reuses a result, skips CI or approves a change. Run every required
check at the new head. Exit 0 means the report was produced. For exit 2,
check the input file and confirm both commits are available locally.

Run `node --test packages/ci/examples/check-review-revisions.mjs` for an
isolated example with real Git commits, a move, a stale receipt and a dirty
working tree.
