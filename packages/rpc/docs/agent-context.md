# Agent runtime context

`AgentRuntimeContextSchema` validates the per-turn host state rendered by
`renderAgentRuntimeContext` into the agent's hidden instructions.

Free-form metadata strings must contain no CR or LF and at most 4096 UTF-16 code
units. This includes connector fields, repository identifiers and paths, GitHub
names, cloud usernames, billing strings, wiki titles and paths, tab metadata,
capabilities, and limitations. Optional and nullable fields retain those forms.

When billing supplies a balance but `lifetimeChargedUsd` is null, the
instructions report the balance and mark lifetime spend as unknown. An
explicit `"0"` still renders as `$0 spent`.

`boundToolResult` counts its truncation marker against the UTF-8 byte budget.
A budget smaller than the marker returns only the part that fits. Even at
zero bytes, callers can read `truncated`, `totalBytes`, and `totalLines`.

A recent card's `setup` draft is metadata throughout. Its step names and cut
prompts, `applyTo`, `trigger` and `gate` are user- and model-authored draft text
with no newline rule of their own, so the client collapses each one's whitespace
before it posts the turn; a raw draft string fails this schema at the server
boundary and the turn is rejected rather than answered.

The model host's turn and stream endpoints parse `context` with this schema and
refuse a request whose context fails it with `request_invalid`. Render only a
parsed context: the renderer replaces every line break in string metadata with a
space and truncates each value to 4096 code units, but it interpolates numbers
and reads required fields as the schema types them. A parsed context cannot
introduce another top-level instruction line.

A line break is CRLF, CR, LF, vertical tab, form feed, U+0085, U+2028 or U+2029.
The schema refuses only CR and LF: a title that holds one of the others still
reaches the model, on one line. Repository updates and selected context are one
line of JSON, with U+0085, U+2028 and U+2029 escaped.

Wiki bodies, public repository descriptions, and onboarding transcript messages
accept multiline text. The renderer splits at every line break and prefixes every
body line with `|`, limiting each line's content to 4096 code units without
splitting a surrogate pair. A wiki note carries a truncation notice if either
the client or the renderer cut its text. During onboarding, the zero-based
`step` must be below `stepCount`. Omit onboarding once it finishes.
