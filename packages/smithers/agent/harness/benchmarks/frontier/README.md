# Smithers eval results

Open the latest run from a Smithers checkout using Node 24 or newer. No install,
account or network is needed to build and open the report.

```sh
cd packages/smithers/agent/harness/benchmarks/frontier
node report.ts report.html
```

Open `report.html` in a browser. The file embeds its data, fonts and styles.
Select an eval for both reference runs, methods, source links and missed case
IDs. Search or filter before exporting CSV to limit the rows. One row is one
measurement. Reference columns belong to the same task set. A partial run
shows its actual denominator and hides references. Gray squares are pending.

## What was measured

The [recorded run](latest.json) covers **5,175 cases in 199 calls**. It finished
on 2026-12-28 UTC using `gpt-6.3-astra` at `xhigh`. Cloudflare Containers
prepared the data and graded it. A host-side subscription client sent only the
questions, requested no tools, checked the live account catalog and matched
the model and effort to the completed turn record. A profile selection change,
a usage check and a session startup failure interrupted dispatch before those
calls. Remaining cases resumed without replaying completed predictions.

| Task set | Cases | Protocol |
| --- | ---: | --- |
| [AIME 2025](https://huggingface.co/datasets/opencompass/AIME2025) | 30 | I then II, one per call. Integer strings, with the degree unit removed from one key. |
| [CRUXEval-O](https://github.com/facebookresearch/cruxeval) | 800 | 20 per call. Predict Python output. Compare bounded literals recursively, including types, without executing code. |
| [GSM8K](https://github.com/openai/grade-school-math) | 1,319 | Full test split. Exact final numeric strings without commas. |
| [BIG-Bench Hard](https://github.com/suzgunmirac/BIG-Bench-Hard) | 2,896 | 12 complete subsets. Exact option, number or truth-value strings. |
| [Record transforms](../cell-comparison/README.md) | 50 | Five families of ten, inputs in the prompt. JSON object order is ignored. |
| Affected packages | 40 | Return the changed packages and their transitive dependents. |
| Retry eligibility | 40 | Resolve duplicated and shuffled attempts against a retry limit. |

GSM8K and each BBH subset start with ten questions and continue in batches of
up to 40. Smithers cases use batches of ten. Each answer comes from a single
response to its batch. Cases in a batch share context. Tokens include cached
input and client instructions. Calls and tokens cover graded turns only.

These are direct model measurements. The record tasks reuse the cell study's
fixture data with a different protocol. They do not rerun the original tool arms
or measure the production agent loop. For those use the
[cell study](../cell-comparison/README.md) and [regression suite](../../../regression/README.md).
The BBH results cover only the named subsets. Prior exposure to public problems
is unknown. Prompting, sampling, tools and scoring differ across publications.
Treat the comparisons as context and avoid inferring a head-to-head ranking.

[Reference data](references.json) uses each BBH subset's own published
`accuracy` for Codex with chain-of-thought and direct prompts, in that order.
The other sources are the [DeepSeek model card](https://huggingface.co/deepseek-ai/DeepSeek-R1-0528),
[CRUXEval abstract](https://arxiv.org/abs/2401.03065),
[GPT-4 report, Table 2](https://arxiv.org/pdf/2303.08774#page=7) and
[Smithers' original two arms](../cell-comparison/observed-2026-11-05/summary.json).
The table shows the first listed reference. Select a row for both.

## Collect another run

Use Python 3.11 or newer with the standard library. Run from this directory.
The first command fetches the pinned datasets and checks every file against
[data.sha256](data.sha256). Keep questions, answers and client logs private.
Follow the upstream datasets' terms.

```sh
python3 benchmark.py fetch data
python3 benchmark.py list data
python3 benchmark.py prompts data --suite affected
```

`prompts` emits answer-free JSON Lines with the prompt, SHA-256 of its UTF-8
bytes, suite name, zero-based start and count. The model adapter runs on
the authorized host. Set `ADAPTER` to the path of your model client wrapper,
and `MODEL` and `EFFORT` to the verified model ID and reasoning level. The
wrapper reads the exact prompt bytes on stdin, independently hashes them, and
prints a JSON object with `promptHash`, `model`, `effort`, `tokens` (integer)
and `answers` (one JSON array in prompt order). It must verify runtime metadata
itself and exit nonzero on failure or rerouting. The runner checks the receipt
against the expected ID, effort, prompt and batch size. Identity fields in
imported files are assertions by their producer.

Only `run` spends model capacity. Try the 40-case suite first. Repeat
`--suite` for multiple groups or omit it to collect the entire campaign.
Put any adapter arguments after the adapter path.

```sh
python3 benchmark.py run data --suite affected --answers answers \
  --model "$MODEL" --effort "$EFFORT" --adapter "$ADAPTER"
python3 benchmark.py grade data --answers answers \
  --model "$MODEL" --effort "$EFFORT" > run.json
node report.ts report.html run.json latest.json
```

Choose the run in the report selector. A valid affected-only run shows four
calls and 40 cases. Reusing the same answers directory resumes verified batches.
An interrupted adapter leaves an incomplete receipt. Preserve that evidence
and start a separate campaign after diagnosis. For a digest mismatch, check
the revision and fetch to a fresh directory. Never substitute a different split.

For Cloudflare grading, stage only the scorer, validated data and answer
receipts in an empty directory. The box needs no model credentials or shared
cache. With a configured `cfbox` client on the host, run the following.

```sh
stage=$(mktemp -d)
cp benchmark.py custom.py prompt.py data.sha256 "$stage/"
cp -R data answers "$stage/"
cfbox run --cpu 1 --artifact run.json --output results.tgz "$stage" -- \
  sh -c 'python3 benchmark.py grade data --answers answers --model "$1" --effort "$2" > run.json' sh "$MODEL" "$EFFORT"
tar -xOf results.tgz run.json > cloud.json
node report.ts report.html cloud.json latest.json
```

## Verification and updates

```sh
python3 -B test_benchmark.py
node --test report.check.ts
node browser.check.mjs
```

The browser check uses the workspace Playwright install with Chromium. Set
`CHROME` to a compatible executable if it is installed separately. The tests
need no model. The TypeScript API exports `summarize` and `render`.

Version 1 is additive. Existing cell, Harbor, SWE-bench and regression artifacts
stay in their original formats. The report accepts v1 files from this protocol
and rejects unknown batches, duplicates and changed prompts. The complete
snapshot supplies the pinned prompt manifest. A new corpus or prompt requires
a separate protocol version and reference review. To refresh scores within v1,
first compare the new full run with the prior file, retain the previous
revision, record the UTC observation time and grading job, replace
`latest.json` and rerun the checks. Rebuild from the prior revision to recover
an earlier report. Raw responses and provider session identifiers stay out of
the snapshot. Hashes allow an operator with the original receipts to check them.
