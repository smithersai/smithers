---
"@smthrs/platform-node": patch
---

`TestNodeRuntime.sqliteObjectStorage().list` honors `limit`, as a Durable Object's storage does. It returned every key
of the prefix, so code that pages a listing could pass its tests while it read, or deleted, more than one page.
