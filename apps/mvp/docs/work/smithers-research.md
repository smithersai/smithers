---
title: Smithers Research
status: done
area: flows
owner: Claude p32-research
updated: 2026-12-28
links: [../features/smithers-research.md]
---

The [Worker](../../../research/README.md) runs one durable pass per cron tick. The question
owns its tree, brief history, ranked evidence and answers. Deployment chooses the first topic
and cadence. The schedule defaults to off.

## 28 December 2026

- An answer ledger. The answer changes only for a located new passage or a lost cited one.
- Every number an answer writes in digits must appear in a passage it cites. A live pass had
  given correct dates that no cited passage stated.
- Quote checks against the cited page, repeated before each pass. An unreadable page is
  never reported as a change.
- A page and a Markdown file for readers. JSON stays the default response.
- `pnpm research` runs the production Worker locally. `demo` needs no key.
- A finished question keeps watching its sources. Before, it stopped for good.

The suites drive the bundled Worker in workerd with a scripted network. They interrupt a
search, replay it, resume a pass cut short, reuse evidence after a failed synthesis, and cover
rewording, lost and returned passages, unreadable pages, repeated passages, repeated plans, a
campaign from the previous version and hostile page text.

## Still open

- No outside person has used it. Three people keeping a question for three weeks is the test.
- PDFs and pages that need JavaScript cannot be checked. Some sites refuse automated readers.
- Nothing measures whether a located passage supports the claim beside it.
- No hosted deployment is active.
