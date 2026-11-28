# Projects on Home

Open `/app` while signed in to see your full-width Overview across organizations: a live status strip, clickable **Needs attention** items, **Running agents**, and your saved **Projects** cards with links into each project's repository, stack, Workbench, and Runs. Home chat stays one keystroke away via `Chat ⌘K` (or opens automatically while a home chat answer is streaming) in a slide-over drawer rather than splitting the Overview canvas. Signing in from `/` returns directly to `/app`.

The list is private to your signed-in account. Every device signed in to that account reads the same roster from the server. The tab clears the previous counts when the account or its authority changes. When a roster or summary read is refused, the tab hides it and checks the session again.

| Field | Source |
| --- | --- |
| Needs attention | Clickable items from failed TODOs (`/stack/$number`), TODOs in review with a confirmed non-draft pull request (`/pull/$prNumber`), stalled repository agent runs (`/runs/$runId`), plan nodes blocked on Will (`/workbench?pane=plan&node=$id`), live `core/waits` approvals/questions (`/app/queue`), and (for deployment admins) waiting/stalled/errored observed fleet sessions (`/app/fleet`) |
| Running agents | Active repository `agent_runs`, uncovered queued/working TODOs, and (for deployment admins) active scrubbed `observed_sessions` across hosts |
| Open TODOs | The project's stack, counting TODOs with an open position (links to `/$owner/$repo/stack`) |
| Open plan nodes | Plan nodes whose status is other than `done` (links to `/$owner/$repo/workbench`) |

Counts and items require Member access to that repository and respect the private operations policy. Deployment-wide `fleetSessions` are returned only to signed-in deployment admins and never include transcripts or credentials. A zero means the source answered and found no matching items. A missing draft status or unreadable source leaves the attention total unavailable. Completed reads stay visible if other reads hit the deadline. Projects are ordered by combined attention totals, active agents, open TODOs, and name, ahead of projects with unavailable totals.

## Save a known project

Enter `owner/repository` in **Repository** and press **Add project** or Enter. The app shows when the write is pending, clears the field and refreshes the roster after the write succeeds, and keeps the entry available for retry on failure. Saving a repository again keeps one entry. **Refresh** loads changes made on another device or in a project. A pending addition keeps its result when you leave Home and return on the same account.

The app’s Add project form runs the person-only `app/project/add` flow after a trusted button press, including keyboard activation. Its step sends `POST /api/me/projects` with JSON `{"project":"owner/repository"}` through the account-bound transport. The request uses the owner’s existing session and carries the expected account from the form. A successful request returns `200` and the canonical lowercase `project`. The route rejects an account mismatch, a delegated credential, a malformed path, or extra payload fields. The `projects.add` span and log, and the `smithers_projects_adds` counter, record the outcome by code.

`GET /api/me/projects` returns the owner’s `projects` array. `GET /api/me/projects/summaries` adds the access state and counts for those entries. Summaries return up to eight projects per request. When the response includes `nextAfter`, the tab requests the next page using `?after=` and displays counts as each page arrives. Both reads use private, non-cacheable responses. Admission writes a personal reference without consulting GitHub, changing a repository's access, or starting an import.

See [decision 0177](../decisions/0177-personal-project-roster.md).
