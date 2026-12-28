---
"@smthrs/build-cli": patch
"@smthrs/build": patch
---

Write the record of a large step in a fraction of the time. A record was handed to the compressor one path at a time; it now goes in blocks of 64 Ki characters. The stored bytes are the same.
