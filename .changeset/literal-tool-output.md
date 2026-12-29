---
"@smthrs/harness": patch
---

An agent now reads source code exactly as the file holds it. Everything a cell printed used to reach the model with `<`, `>` and `&` written as `&lt;`, `&gt;` and `&amp;`, so text copied into an edit could miss, and a model could write the entities into a file. Output still cannot close the block that marks it as data: only a `<` that would do that, or start a chat control token, is escaped.
