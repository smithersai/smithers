---
"@smthrs/registry": patch
---

When the native filesystem helper is missing or unusable, a flow body that cannot be read now fails with the helper's own message and how to install it. `body_unavailable` used to name only the flow file, although that file was fine. Discovery errors already named the helper.
