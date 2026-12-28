---
title: "Flow edit requests"
description: "Shared prompts for flow edit TODOs."
---

`flowTitle` supplies the TODO and Merge flow titles. `projectFlowsDirectory` is `.smithers/flows`, and `flowFile` names the `.smithers/flows/<name>/flow.ts` a new flow gets.

`flowEditPrompt` takes the flow's `name` and `source` from its Flow card and names `source.path`, the file the flow lives in. A second entry file beside a `flow.vibe` or `flow.mdx` would replace the flow, so only a built-in flow, which has no file yet, is given `flowFile`. A proposed diff is quoted, untrusted context. `flowEditTodoInput` takes the same flow and produces the request text and a title from the first request line. These helpers construct data and never execute a diff.
