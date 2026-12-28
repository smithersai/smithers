# Smithers Research

Smithers Research keeps a question open. It searches again on a schedule, and it changes the answer only when it can
name the source that changed it.

```text
ANSWER CHANGED
  The free plan includes 250,000 messages a month, down from 1,000,000 [4].

Because
  The changelog announces a lower allowance, and the pricing page no longer states the old one.
  + [4] acmequeue.example/changelog: "From this month the free plan includes 250,000 messages per month, down from 1,000,000."
  - [1] acmequeue.example/pricing: "The free plan includes 1,000,000 messages per month."
```

## Try it

You need this repository, Node 26 and pnpm. From the repository root:

```sh
pnpm install
cd apps/research
pnpm research demo
```

The demo runs three passes over invented pages in a few seconds. It needs no key and no network. Open
`.research/demo/answer.html` to see the page it writes.

## Ask your own question

```sh
pnpm research ask "Which Node.js releases still receive security fixes?"
pnpm research check
```

`ask` runs the first pass. `check` runs another pass for every question you keep. Run it whenever you like, or from cron.
Each question gets a directory in `.research` with two files to read:

| File | Use |
| --- | --- |
| `answer.html` | The answer, what changed it, and the sources. One file with no scripts. |
| `answer.md` | The same record as Markdown. Commit it to keep research beside the code that depends on it. |

A pass runs five searches unless you pass `--searches`. You need Claude Code installed and logged in, or an OpenAI key in
`OPENAI_API_KEY`, which is used when it is set. `--model claude` and `--model openai` choose one. Run `pnpm research --help` for the
other options.

`check` exits with 1 when a pass does not finish, after it has tried every question. Evidence already found is kept. If you
stop a pass with Ctrl-C, the next `check` finishes it instead of starting over.

With the Claude Code login, Claude opens pages from your machine. It runs behind a local proxy that reaches only public HTTPS
hosts, so a hostile page cannot send it into your network. If `HTTPS_PROXY` is already set, that proxy is used instead and
decides what is reachable.

## What you can rely on

**An answer changes only when a source does.** Ask a model the same question twice and it words the answer differently.
Smithers Research discards a rewrite unless it cites a passage found since the last change, or drops one that has
disappeared. At least one of those must be new to this pass. The history shows both kinds and the words that changed.

**A program looks for every quote.** A researcher must copy a passage from the page it cites. The Worker fetches that page
and looks for the passage. No model takes part. Letter case, spacing, quotation marks, dashes, footnote markers and
Markdown formatting may differ. A changed word or number does not match. An answer can cite only passages that were found, and every number it writes
in digits must appear in one of them.

**A page that could not be read is never reported as a change.** Refusals, timeouts, PDFs, server errors and pages with
almost no text leave the last result in place and say why the attempt failed. A page counts as gone only when its server
answers 404 or 410. One case gets past this: a site that answers normally with a long consent screen instead of the page
looks like a page that lost the passage. Follow the link before you act on a loss.

**Sources are read again before each pass.** When a passage behind the current answer disappears, the page says so. A
settled question is then searched again.

A located quote shows that the page says those words. It does not show that they are true, or that the claim follows from
them. Read the passage before you rely on it.

## How a pass works

1. Reread the pages the current answer cites.
2. Choose the open lead that has waited longest for its priority. Write new search briefs for it.
3. Search. Each brief gets up to five independent researchers with different aims. Look for each quote on its page.
4. Review the evidence. Continue, split, finish or drop the lead, and carry closed leads up into their parent.
5. Weigh the evidence nobody has weighed yet against the current answer. Skip this step when there is none.

The tree, the evidence and the answers live in the question's own SQLite database. Smithers owns admission, step replay,
alarms and recovery, so an interrupted pass continues from the last completed step.

## Run on Cloudflare

The app owns its [Smithers flow](.smithers/flows/research/flow.ts) and its
[Alchemy stack](alchemy.run.ts). Each installation runs one active campaign. Set these
values in the deployment environment.

| Setting | Meaning |
| --- | --- |
| `ALCHEMY_STAGE` | Deployment stage for the Worker |
| `RESEARCH_CAMPAIGN` | Stable tree name. Use a new name for a new topic. |
| `RESEARCH_TOPIC` | Public research question of up to 300 characters |
| `RESEARCH_CRON` | Cloudflare cron expression in UTC. Omit to disable new runs. |
| `RESEARCH_MAX` | Optional ceiling of 5–100 researchers per round. Defaults to 100. |
| `RESEARCH_REVISIT_DAYS` | Days before a settled question is searched again. Defaults to 7. `0` searches on every tick. `never` only rereads the cited pages. |
| `OPENAI_API_KEY` | Secret binding with access to Astra, Luna and web search |

Configure Cloudflare access and Alchemy state in the deployment environment. Keep
keys out of flow inputs, source files and command arguments. Only use material suitable
for submission to the model provider and public search.

```sh
cd apps/research
pnpm run plan
pnpm run deploy
```

For example, `0 17 * * *` runs daily at 17:00 UTC. An enabled schedule incurs model and
search charges. The ceiling limits assignments, not spending. Each round adds planning,
synthesis, any ancestor reviews and up to two calls to weigh the answer. Repeated briefs trigger one additional
planning call. A settled question that is not due for a search makes no model call. The engine can repeat an
interrupted provider call before it seals. Removing the cron stops new rounds and
preserves the tree. An already running round can finish.

## Read the results

The Worker has no public route. Bind it as a private service named `RESEARCH` in a
trusted reader. `GET /` returns JSON with `answer`, `answers`, `sources`, `active`, `tree`, `rounds`, `issues`, `totals` and
`findings`. Send `Accept: text/html` or `?format=html` for the page and `text/markdown` or `?format=md` for the Markdown
file. Writes are only available to the scheduled handler. Page through the
ranked evidence with `?offset=100`, then `?offset=200` and so on. Rankings can change
while `active` is true. Use finding IDs to follow references in summaries.

```ts
const response = await env.RESEARCH.fetch("https://research/")
const { answer, answers, tree, findings } = await response.json()
```

`answer` holds the text in force, the finding IDs it cites and the ones whose passage has disappeared. `answers` holds the
last 200 passes that reached this step, newest first. Its `outcome` is one of:

| Outcome | Meaning |
| --- | --- |
| `first` | The first supported answer |
| `changed` | A new or lost source changed the answer. `because` lists the finding IDs. |
| `held` | The evidence was weighed and the answer stands, or there was nothing new |
| `reworded` | A rewrite that named no new or lost source. Discarded. |
| `unsupported` | An answer that cited nothing, cited a passage that was not found, or gave a number no cited passage states. Discarded. |
| `unweighed` | The model gave no usable reply. |

After `unsupported` or `unweighed`, the next pass weighs the same evidence again. After three such passes in a row, the
question waits for its next search before it asks again.

Each finding carries a `status`: `found`, `missing`, `gone`, `unread`, or null when the researcher supplied no quote.

Each lead has a stable numeric ID and a parent ID. A null parent identifies the root.
Each finding includes the claim, supporting evidence, source URL, score, number of
sightings and first reporting `run`, `lead` and `slot`. Scores reflect researcher
assessments.

To publish the page, put a Worker with your own access control in front and forward the request.

## Research policy

- Open leads earn a point per waiting round on top of an Astra priority of 1–5.
  This lets a focused lead keep going while giving siblings a turn.
- Astra provides 10–20 distinct briefs, or one for every five researchers below a ceiling of 50. Five independent Luna searches cover primary
  sources, deployments, measurements, counterexamples and recent developments.
  Up to five requests run concurrently. A lower ceiling can trim the final group.
- Each researcher can return zero to three HTTPS-cited findings. Each arrives in a
  transaction. Relevance contributes 60 points and source strength contributes 40.
  Normalized claim and canonical URL identify repeats. Repeats count as sightings,
  keep the highest score and add no novelty. Independent sources remain separate.
- The planner sees the path, previous synthesis, children, recent briefs and selected
  prior findings. The database retains all assigned briefs. A repeated brief stays eligible only if every
  researcher assigned to it failed, or when a closed question is searched again. A pass with no new brief searches nothing
  and counts as a pass without new evidence.
  The planner can propose up to four distinct children or continue directly.
- Two complete passes without new evidence prune a lead. Failed searches never
  count toward that threshold. A failed plan or more than 30% failed
  researchers leaves the tree unadvanced. Individual failures appear in the report.
  When synthesis fails, the next tick uses the existing results without repeating searches. Completed and pruned
  branches retain their summaries and citations. A closed root opens again when a passage its answer cites disappears, or
  after `RESEARCH_REVISIT_DAYS`.
- The Worker fetches only public HTTPS pages on the default port, checks every redirect, reads at most 3 MiB in 20 seconds
  and stores the quote, not the page. No model sees the fetched text.
- Duplicate and overlapping ticks are skipped. Smithers owns admission, step replay,
  alarms and recovery. The engine retains its settled journal for seven days.
  Research history is independent of that retention window.

## Check the workflow

```sh
pnpm -C apps/research check
pnpm -C apps/research test
```

The suites need no credential. They run the bundled Worker in workerd with a SQLite Durable
Object, real alarms and a scripted network, and they cover an interrupted search, replay, lost sources, unreadable pages
and hostile page text. They do not measure live model quality.
