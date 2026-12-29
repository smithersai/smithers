---
"@smthrs/model": patch
"@smthrs/platform-browser": patch
---

Recognize the context overflow a llama.cpp server reports, so a long session on a local model compacts instead of stopping with "Model rejected the request". Declare the browser SQLite API type through an import, so consumers without `skipLibCheck` no longer see a missing `SQLiteAPI` name.
