---
"@smthrs/fs": patch
---

A flow with no payload fields now projects as a command that takes no arguments and no options. Before, `SchemaBridge` refused it as `unsupported_schema`, because an empty Effect struct's JSON Schema names no properties, so a no-input flow could not be served on the command line, over HTTP or over MCP. Uses the library catalog's `@smthrs/fs` entry.
