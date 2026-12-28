---
"smithers-ci": patch
---

Generated workflows now use full history and tags when every selected job
starts with a single unconditional checkout requesting `fetch-depth: 0`.
The job inventory can include the optional `fullHistory` flag. Mixed jobs
keep the shallow checkout and report the difference in the conversion notes.
