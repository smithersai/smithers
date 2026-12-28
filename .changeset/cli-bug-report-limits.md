---
"@smthrs/cli": patch
---

`smthrs bug` refuses a summary over 500 characters or a report over 256 KB before asking for consent, and names the limit. Before, the endpoint refused the post and the command printed only its status.
