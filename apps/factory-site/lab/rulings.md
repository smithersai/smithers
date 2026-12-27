# Decisions

A correction can last one action, one accepted revision or the life of a repository
decision. The author and the reviewer are recorded separately. The labels
“Agent” and “Maintainer” describe which local interface made the change. They
do not authenticate a person. The owner of the runner controls its files.

Read the active decisions, outstanding references and time-based reviews.

```sh
node smithers-factory.mjs lab rulings '{"op":"inspect"}'
```

Propose protecting the worker budget. The preview runs against both profiles.
Supply the source that explains the choice.

```sh
node smithers-factory.mjs lab rulings '{"op":"suggest","key":"ceiling","value":2,"reason":"Keep this runner within two slots","source":"Runner capacity review","scope":"repository"}'
```

The optional `until` is the next review date in UTC, formatted YYYY-MM-DD.
Use scope `run` for a temporary response which stores no rule or instruction
text. Scope `branch` pins a note to the current accepted revision. Approval and
mandatory checks apply to repository proposals.

In Decisions, choose guidance or require review. Only a maintainer can approve.
The headless command takes the proposal ID returned above.

```sh
node smithers-factory.mjs lab rulings "{\"op\":\"approve\",\"id\":\"$ID\",\"classification\":\"protected\"}"
node smithers-factory.mjs lab rulings '{"op":"cite","key":"ceiling","kind":"documentation","label":"Runner guide"}'
```

Accept the implementation separately in Changes. Rehearse again after a relevant
change with `{"op":"rehearse","id":"…"}`. A later approval supersedes the earlier
ruling. Each registered prompt, test, skill, document or agent reference keeps
its previous version until a maintainer records the repair in Decisions. The
`ack` command takes `id`, `version` and a `receipt`. Use `retire` with `id`
and `reason` to archive an obsolete ruling. When it has no successor use an
empty version to acknowledge retirement. The checks cover registered references.
Edits to external documents and agent memories remain with their owners.

Inspect **Generated entry points** on an approved rule. Factory resolves the
public function from the generated integration step on each profile. A renamed
function follows that step. A missing or ambiguous entry point or an observed
setting different from the approved value asks for a rationale review. This
covers these generators, without parsing arbitrary external source trees.
Default worker counts use the effective limit. For example, reducing the ceiling
to two breaks a protected default of four even if the settings file still says four.
