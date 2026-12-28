---
"@smthrs/migrate": minor
"@smthrs/cli": minor
---

`smthrs migrate --apply --seat` now takes every seat the CLI resolves. A project
moves to 1.0 on a signed-in Claude Code or Codex subscription, with no API key:

```sh
smthrs migrate --apply --seat claude-code:opus
```

Earlier versions refused it with "No route is configured for the claude-code
provider". The standalone `smithers-migrate` bin still takes `anthropic:`,
`openai:` and `openrouter:` seats only. A host that embeds the migration passes
its own resolver as `seats` to `Command.runNode` or `Command.layerNode`.
