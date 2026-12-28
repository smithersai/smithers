# Review a coding change across turns

Smithers Agent uses one session journal for the interactive conversation,
the change summary and read-only inspection. The terminal and
`smthrs code --record` project that history without asking a model to
reconstruct the work. A worker's files and command outcomes carry its identity.
The JSON view leaves out the conversation, command output and arbitrary
arguments. File names can still reveal project details.

An exit code describes the command when it ran. An edit after that command
changes what the developer needs to review. The terminal can flag a known
change in a declared input, but an ordinary shell command has an open set of
dependencies. Only a host that knows the complete check, environment and inputs
can establish that an earlier success applies now. The
[SDK](../../../../packages/smithers/agent/docs/guides/change-record.md)
makes that comparison explicit. It never reruns an action during inspection.

Use `smthrs code` for interactive approval, Ctrl+S to review, and
`smthrs code --continue` to return to a conversation. Headless prompts
deny consequential actions by default. Existing callers of `smthrs tui`
keep their previous settings. The
[terminal guide](../../../../apps/tui/README.md) describes the controls.
