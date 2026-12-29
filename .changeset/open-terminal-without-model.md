---
"@smthrs/cli": minor
---

Open the terminal without a model: choose **Look around first** in the setup
menu, then type `/connect` to connect one and continue the same conversation.
`smthrs doctor` now counts key files, an account pool, and Codex and Claude
Code logins as connected providers, warns when `SMITHERS_OPENAI_AUTH=chatgpt`
has no login behind it, and suggests connecting a model or creating a flow
when either is missing.

A folder under your home directory no longer reports `~/.smithers`, where the
terminal keeps its sessions, as Smithers 0.x state.
