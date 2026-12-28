# Reuse the instructions from a coding conversation

A developer can get a good result in the terminal without ever writing a flow.
They may want to repeat the same work on another file. They also need to know
which parts of a private conversation they are about to put in a repository.

Use a local Markdown flow for this. Start with the instructions the developer
selects. Show the proposed files and the part that will change. Require
confirmation before writing. Do not export the assistant's answers, tool
results or grants. The person must review their own words for project details
or sensitive information before saving or sharing the files.

A conversation cannot establish that the new flow ran successfully. Keep
the draft separate from the evidence that [saving an existing run](../../../../packages/smithers/docs/save-as-flow.md)
requires. Check the rendered instructions with two inputs offline. Running the
flow with a new input requires a new plan and its own permissions.

For the first session, use the approval defaults of `smthrs code` when a
person opens `smthrs` in a terminal. A script reading help must never be
asked to sign in. Keep provider sign-in in the provider's own tool and return
control of the terminal to Smithers afterward. An explicit choice to use a
subscription for one session does not set a new shell default.

A person with no provider tools can type a key for one session. Keep the
key in memory for the selected provider. Never copy it into the process
environment, child commands, conversation or saved flow. Keep a practice
repair available without an account.

A task can vary in several places. Store each input's default with the
instructions so the same review covers both. Replace each placeholder
once. A value containing a second placeholder must stay literal. Keep
existing single-input flows readable and runnable without migration.
