# Repository waitlist

People can request hosting for a repository that is not on Smithers yet through `POST /api/waitlist/join`. [Decision 0172](../decisions/0172-progressive-disclosure-and-cause-receipts.md) records the intent-triggered UX.

## Contract

- **Route:** `POST /api/waitlist/join` with `{ repoUrl, workflowNote? }`.
- **Body limit:** `4,096` bytes enforced at admission (`worker/BodyLimits.ts`) before JSON parsing.
- **Rate limit:** dedicated `WAITLIST_LIMIT` bucket (60 requests per network per minute) in `worker/Throttle.ts`. Fails closed with `503` if the limiter errors.
- **Normalization:** HTTPS URLs only, no embedded credentials, no non-default ports, query and fragment dropped. GitHub URLs require a two-segment repository root. The repository name follows the Repo API contract, including organization profile repositories such as `.github`.
- **Auth boundary:** delegated run credentials return `403 person_only`. An unresolved session cookie, refused `Authorization`, or refused device-principal header returns `401 authentication` instead of falling back to anonymous writes.
- **Storage:** Postgres table `waitlist_entries` (migration `0134_waitlist_entries.ts`), unique on `(normalized_url, requester)`. Resubmission returns the same `position`. Anonymous rows never store free-form notes. The terminal browser binds signed-in requests to the person ID from its last session read. Signing out or switching accounts before submission requires a fresh session read before requesting as the new person.
- **Observability:** span and log line `waitlist.join` and counter `smithers_waitlist_joins`, by `outcome`. No credentials or raw payloads are logged.

## Team review

Requests are stored in the hosted app’s Postgres database. Using a read-only database session, look up the position shown to the visitor. For example, in `psql` set `receipt` to the number from **Requested · #…**.

```sql
SELECT position, normalized_url, created_at
FROM waitlist_entries
WHERE position = :'receipt'::bigint;
```

To see recent requests, use the same columns with `ORDER BY position DESC LIMIT 50` in place of the `WHERE` clause. Hosting approval is a separate team decision. For the terminal app, a hosting operator then uses **Add repo** to import the approved repository.
