# 0178. Add a repository before opening its terminal workspace

Accepted 2026-11-29. When asked what should happen on someone's first visit to `smithers.sh/owner/repo`, Will said they should have to add the repository.

For the terminal-first app, adding a repository is an explicit action. Visiting a URL for a repository that requires adding must leave the repository, sandbox and storage state untouched. Creating a sandbox, seeding a README or mounting a tree cannot count as the add action. Existing access checks still apply after a repository is added.

Acceptance should exercise both paths with the same repository: visit the URL before adding it and verify that nothing was provisioned, then explicitly add it and open it with the appropriate permissions. Apply the same prerequisite to sandbox open through the API, CLI and MCP.
