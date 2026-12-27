# Smithers Research

Smithers Research investigates one open lead each time a Cloudflare Cron Trigger fires.
Astra plans a direct pass, Luna researchers search the web, and Astra uses the results to
continue, split, prune or finish the lead. The tree, ranked evidence and search history
live in the campaign’s SQLite-backed Durable Object.

For example, a first pass on Smithers Factory might surface competition as a promising
lead. After a pass on competition, Astra might open a Warp.dev lead and keep investigating
it directly for several rounds. When the last child of a lead closes, Astra synthesizes
the children into their parent in the same run. This can continue up to the root.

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
| `RESEARCH_MAX` | Optional ceiling of 50–100 researchers per round. Defaults to 100. |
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
synthesis and any ancestor reviews. Repeated briefs can trigger one additional planning call. The engine can repeat an
interrupted provider call before it seals. Removing the cron stops new rounds and
preserves the tree. An already running round can finish.

## Read the results

The Worker has no public route. Bind it as a private service named `RESEARCH` in a
trusted reader. `GET /` returns JSON with `active`, `tree`, `rounds`, `issues` and
`findings`. Writes are only available to the scheduled handler. Page through the
ranked evidence with `?offset=100`, then `?offset=200` and so on. Rankings can change
while `active` is true. Use finding IDs to follow references in summaries.

```ts
const response = await env.RESEARCH.fetch("https://research/")
const { tree, findings } = await response.json()
```

Each lead has a stable numeric ID and a parent ID. A null parent identifies the root.
Each finding includes the claim, supporting evidence, source URL, score, number of
sightings and first reporting run, lead and assignment. Check cited pages before
relying on a claim. Scores reflect researcher assessments. The Worker does not
independently verify source contents.

## Research policy

- Open leads earn a point per waiting round on top of an Astra priority of 1–5.
  This lets a focused lead keep going while giving siblings a turn.
- Astra provides 10–20 distinct briefs. Five independent Luna searches cover primary
  sources, deployments, measurements, counterexamples and recent developments.
  Up to five requests run concurrently. A lower ceiling can trim the final group.
- Each researcher can return zero to three HTTPS-cited findings. Each arrives in a
  transaction. Relevance contributes 60 points and source strength contributes 40.
  Normalized claim and canonical URL identify repeats. Repeats count as sightings,
  keep the highest score and add no novelty. Independent sources remain separate.
- The planner sees the path, previous synthesis, children, recent briefs and selected
  prior findings. The database retains all assigned briefs. A repeated brief stays eligible only if every
  researcher assigned to it failed.
  The planner can propose up to four distinct children or continue directly.
- Two complete passes without new evidence prune a lead. Failed searches never
  count toward that threshold. A failed plan or more than 30% failed
  researchers leaves the tree unadvanced. Individual failures appear in the report.
  When synthesis fails, the next tick uses the existing results without repeating searches. Completed and pruned
  branches retain their summaries and citations. A closed root stops model calls.
- Duplicate and overlapping ticks are skipped. Smithers owns admission, step replay,
  alarms and recovery. The engine retains its settled journal for seven days.
  Research history is independent of that retention window.

## Check the workflow

```sh
pnpm -C apps/research check
pnpm -C apps/research test
```

The integration test runs the bundled Worker in workerd with a SQLite Durable Object,
real alarms and a scripted model stream at the network boundary. It interrupts a run
with one outstanding call, restarts the object, checks replay and reads the resulting
tree. It needs no provider credential. It does not measure live model quality.
