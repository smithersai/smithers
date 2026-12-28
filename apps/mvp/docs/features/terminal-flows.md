# Reuse a coding conversation

Open `smthrs` in the project. If you need a model, the menu offers sign-in
through an installed Codex or Claude Code. Ask Smithers to fix a file.
Inspect the proposed edit before approving it. To pick up where you left
off, run `smthrs -c` in the same directory.

When the change works, enter `/save-flow`. Choose the instructions to keep
and the text to replace on each run. Review the access, example and files.
Press **y** to save. The project now has a Markdown flow and a fixture in
`.smithers/flows/<name>/`. Each run uses a fresh plan. A flow that edits files needs a Jujutsu workspace for snapshots.

Press **t** to check how the instructions read with two inputs, **r** to
run the flow on another file or **u** to undo the save while the files
are unchanged. The offline check calls no model.

See [the terminal and shell walkthrough](../../../../packages/smithers/docs/save-as-flow.md)
and [why drafts are separate from completed runs](../decisions/terminal-flow-drafts.md).
