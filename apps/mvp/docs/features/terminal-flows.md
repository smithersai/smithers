# Reuse a coding conversation

Run the [guided installer](../../../../packages/smithers/docs/terminal-install.md)
from your project. It shows the proposed PATH entry before it changes a shell
profile. Choose **1** to work on the project. To return later, run
`smthrs code --plugin workspace` (`smthrs code` on 1.0.0-rc.30).
The workspace plugin lets the agent read files and ask to make changes.
Without a plugin, the new terminal opens a sandbox for calculations.

Sign in with an installed Codex or Claude Code,
enter an OpenAI or Anthropic key for this session or try a practice repair.
You can also press Enter to look around. In a new folder without Git
or ripgrep, `@` offers visible files in that folder. Repositories and
folders with `.ignore` or `.rgignore` still need Git or ripgrep. Use `/help` to browse commands
and `/login` or `/connect` to connect a model. If you write a message first, setup keeps it as an unsent draft.
Review the message and press Enter to send it. Ask Smithers to fix a file.
Inspect the proposed edit before approving it. To pick up where you left
off, run `smthrs code --plugin workspace -c` in the same directory.
Use `smthrs -r` to find a conversation by name or first message.
To ask one question and exit, run
`smthrs --plugin workspace -p "Explain math.js"` with a model connected. This denies edits
and shell commands.

When the change works, enter `/save-flow`. Choose the instructions to keep
and the text to replace on each run. For multiple inputs, add a second or
third change. Each keeps its original text as a default. Review the access,
examples and files.
Press **y** to save. The project now has a Markdown flow and a fixture in
`.smithers/flows/<name>/`. Each run uses a fresh plan. A flow that edits files needs a Jujutsu workspace for snapshots.

Press **t** to check how the instructions read with two inputs, **r** to
run the flow on another file or **u** to undo the save while the files
are unchanged. The offline check calls no model.

To start from what you already repeat, give `smthrs flow draft` the
`history.jsonl` of Claude Code or Codex. It lists instructions found in
several conversations. After `smthrs flow test`, `smthrs flow skill` exports
the flow for Claude Code or Codex.

See [the terminal and shell walkthrough](../../../../packages/smithers/docs/save-as-flow.md)
and [why drafts are separate from completed runs](../decisions/terminal-flow-drafts.md).
