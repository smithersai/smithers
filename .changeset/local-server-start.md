---
"@smthrs/model": patch
---

A model server on this machine now has 300 seconds to start answering instead of 60. A local server such as llama.cpp sends nothing until its first token, so a long prompt on a CPU was cut off while the server was still reading it, then sent again from the start. Remote providers keep the 60-second limit.
