---
title: Check the published Smithers CI preview before setup
status: done
area: ci
owner: Codex
updated: 2026-12-27
links: [../../../../packages/ci/scripts/site/onboarding-prompt.md]
---

The homepage prompt now checks the requested version, Node requirement and executable
before installation. The copied setup accepted a different registry version before
the fix. It now stops on missing or mismatched metadata and passes with the pinned
public npm record. The release pin and npm tags are unchanged.
