# Discover a private workflow

Open **Workflows** in [Smithers](https://factory.smithers.sh/smithers#smithers/discovery) or [TEVM](https://factory.smithers.sh/tevm#tevm/discovery). **Try example** loads fictional activity. Open **Needs you** and expand **Export a recipe** to see the child run and the paper-size decision. In **Reusable workflows**, inspect the three private examples, edit the steps and replay. Accept a passing sequence to download a reusable agent skill. Dismiss hides it until you undo or reload.

## Select your own sessions

From this directory, extract a single session you have permission to read. Choose the command matching your client.

```sh
node discovery-cli.mjs --capture codex /path/to/selected-rollout.jsonl
node discovery-cli.mjs --capture claude /path/to/selected-session.jsonl
node discovery-cli.mjs --capture gemini /path/to/selected-session.json
```

Each invocation reads only that file (up to 64 MiB). The result contains an agent label and recognized steps. Claude assistant tool uses, Codex response item calls and Gemini tool calls map to a fixed vocabulary. Shell commands are classified by their leading words. Unknown actions are skipped. Review the sequence and supply the actual outcome yourself. No command is executed. The extractor omits prompts, replies, paths, arguments and credentials.

Open **Import format → Download example JSON** for a complete editable file. Replace the entries with your selected runs. A minimal pair looks like this.

```json
[
  {
    "id": "a",
    "repo": "owner/repo",
    "title": "Preserve units",
    "agent": "codex",
    "host": "Laptop",
    "status": "shipped",
    "steps": ["inspect", "edit", "test"],
    "seconds": 220
  },
  {
    "id": "b",
    "parent": "a",
    "repo": "owner/repo",
    "title": "Check export",
    "agent": "gemini",
    "host": "Mini",
    "status": "blocked",
    "progress": 80,
    "evidence": "Two layouts passed",
    "decision": "Choose a paper size"
  }
]
```

Choose one JSON array of 1–1,000 records, up to 4 MiB. Every record needs a unique `id`, `repo`, `title`, `agent`, `host` and `status` (locked to `running`, `blocked` or `shipped`). Add a `parent` in the same repository for child runs. The limit is 16 levels. Progress is an integer percentage. IDs, parent IDs, repository, agent and host names allow 128 characters each. Titles allow 256, evidence and decisions 2,048 each, transcripts 65,536. Keep visible details under 262,144 characters in total. If the escaped view exceeds 3,145,728 characters, select a smaller batch. A blocked child moves the whole group to **Needs you**. A group ships when every run ships. Replace the file to refresh the snapshot.

Keep `transcript` out of your file unless you have permission to read and display it. The optional text stays in memory and appears only when you grant access on that run. This is a local display control. Anyone with access to the source file can read it. No session is uploaded, stored in browser storage or sent to a model. **Forget all** clears all imported projects in this tab. Reload also clears them. Keep your own file private and outside version control.

## Check a procedure

Three shipped parent sessions in one repository must share the same ordered steps. Consecutive repeats count separately. A trace with one test cannot satisfy a procedure requiring two consecutive test steps. Allowed steps are `search`, `inspect`, `reproduce`, `edit`, `test`, `review` and `document`. Children never increase the count. Before importing, set `"heldOut": true` on one further parent session per repository. Discovery excludes it from the examples.

Trace replay checks that the held-out group shipped and its trace contains every proposed step in order. It never reruns code or agents. If all four include elapsed `seconds`, the comparison uses the median example duration minus the held-out duration. This is an observed difference between runs. The comparison alone cannot establish how much time automation saved. After editing, test with a fresh held-out case for an independent estimate.

Run the same analysis locally and export a passing proposal by its displayed number.

```sh
node discovery-cli.mjs /path/to/selected.json
node discovery-cli.mjs --accept 1 /path/to/selected.json > SKILL.md
```

Use an empty directory for the export. Only fixed instructions enter the skill. No imported text, session IDs, runtime details or transcripts enter it. Review the file before sharing or installing it.

Run the tests with `node --test discovery.test.mjs`. Set `FACTORY_DISCOVERY_URL=https://factory.smithers.sh/smithers` to exercise the deployed page with test records.
