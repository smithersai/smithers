---
"@smthrs/platform-node": patch
---

The destination proxy sends a `Proxy-Authenticate: Basic` challenge with each 407 response. A lease without a start nonce is checked by process id instead of being treated as a restarted host.
