# Smithers Agent for Python

Use Python 3.10 or newer and an [installed terminal](../../docs/terminal-install.md) connected to a model. Install this client from the repository root with `python3 -m pip install ./packages/smithers/agent/python`. It has no runtime dependencies outside Python and the CLI. The client looks for the per-user install first, then `smthrs` on PATH. Pass `executable` to choose an absolute path.

```python
from smithers_agent import Agent

agent = Agent(".")
print(agent.ask("Where is the parser defined?", budget_tokens=40000))
```

The first request can use the published terminal. The next example requires a current source build with print continuation and change records. Point `executable` at its `packages/smithers/bin/smithers.mjs`.

```python
print(agent.ask("Which edge cases does it miss?", resume=True))
for turn in agent.latest_record()["turns"]:
    print(turn["files"], turn["checks"])
```

Use one writer per directory. Continuation and inspection select its latest session, which can include work by another terminal. A historical exit code alone cannot establish that a test still passes. Check `workersWithoutHistory` for missing evidence. To connect a trusted device, use `environment="ssh://builder/home/me/project"` on a compatible client. The model, files and session stay on that device.

By default the CLI denies consequential actions. Pass `allow_actions=True` only for a trusted project when you intend to permit unattended edits and commands with your account's permissions. The client keeps a local explicit denial. Prompts appear in process arguments and session history. Keep secrets out of them. A nonzero exit raises `AgentError` with the exit code. Inspect the session before resuming an interrupted action.

From this directory run `python3 -m unittest` for argument and record checks. In an installed workspace run `python3 smoke.py` to exercise a recorded reply, continuation and inspection in a temporary project. Remove the client with `python3 -m pip uninstall smithers-terminal-client`. This leaves the terminal and its sessions in place.
