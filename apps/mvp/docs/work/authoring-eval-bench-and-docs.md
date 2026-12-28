---
title: Check the authoring benchmark and document the pilot launch
owner: Claude
area: sdk
status: done
updated: 2026-12-27
links: [../../../../evals/authoring/README.md]
---

The benchmark timed the same 10 rows twice and was outside the typecheck. It now compares the full dataset with one row, and `check` covers it. The README documents the pilot launch that fits the account quota and the upload it needs first. In a Cloudflare Sandbox a planted type error passed the old check and failed the new one. No dataset was uploaded and no training job started.
