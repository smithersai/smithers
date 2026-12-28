---
"smithers-ci": patch
---

`smithers-ci mcp` answers pings and other requests while a check runs, and accepts `notifications/cancelled` for a running or queued call. Tool calls still run one at a time, in order. A second request with an ID that is still in use is refused.
