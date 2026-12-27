# Recover from shell failures

When a shell command fails, check its starting directory and the diagnostic above
the output. A missing executable can mean the required tool is absent from this
environment. A missing file or empty test search can mean the command started
in a different directory than expected.

The [shell command guide](../../../../packages/smithers/agent/std/docs/guides/run-a-shell-command.md)
describes when Smithers adds context. The tool keeps the original exit status
and output, performs no additional reads and never retries the operation.
