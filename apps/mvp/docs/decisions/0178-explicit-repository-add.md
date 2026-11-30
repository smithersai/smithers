# 0178. Add a repository before opening its terminal workspace

Accepted 2026-11-29. When asked what should happen on someone's first visit to `smithers.sh/owner/repo`, Will said they should have to add the repository.

For the terminal-first app, adding a repository is an explicit action. Visiting a URL for a repository that requires adding must leave the repository, sandbox and storage state untouched. Creating a sandbox, seeding a README or mounting a tree cannot count as the add action. Existing access checks still apply after a repository is added.

The release brief (Will, November 2026) specifies who can request hosting and who decides: “Anybody should be able to request a new repo gets added but for now we approve.” An explicit request belongs on the existing [repository waitlist](../features/waitlist.md). The waitlist responds with a submission receipt. Hosting approval applies to the repository and requires a separate decision by the team. Saving a reference in the [personal Projects roster](0177-personal-project-roster.md) is a separate action. Whether every person must save that reference before opening an already-approved repository remains open.

Acceptance should exercise both paths with the same repository: visit the URL before adding it and verify that nothing was provisioned, then explicitly add it and open it with the appropriate permissions. Apply the same prerequisite to sandbox open through the API, CLI and MCP.

## Owner approval at Add time

On November 30 Will confirmed that only he may provision repositories and that he chooses them himself. The hosting owner can enter a GitHub repository and select **Add repo** without submitting a waitlist request or editing a repository list first. Other people can request hosting through the waitlist. A visit alone grants no approval. The hosted deployment sets the operator login privately. The current public importer checks the upstream visibility and identity before publishing the imported workspace.
