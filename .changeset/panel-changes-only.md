---
"@smthrs/harness": patch
---

An agent's context grows more slowly. Each frame used to add a list of every variable the run holds, and the same instructions on reading the call list. A frame now adds only the variables it bound or changed, and the instructions appear once. The full lists return after a compaction. Long runs send fewer tokens, which matters most on a local model.
