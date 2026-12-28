import { Effect } from "effect"
import { SqlClient } from "effect/sql"

// A one-time token an MCP agent mints names the token that minted it, so expiry and revocation reach what it issued
// (docs/features/mcp.md). The remaining indexes serve the storage quotas and per-person retention.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE one_time_auth_tokens
    ADD COLUMN parent_token_id uuid REFERENCES mcp_tokens (id) ON DELETE CASCADE`
  yield* sql`CREATE INDEX one_time_auth_parent_idx ON one_time_auth_tokens (parent_token_id) WHERE parent_token_id IS NOT NULL`
  yield* sql`CREATE INDEX one_time_auth_redeemed_idx ON one_time_auth_tokens (redeemed_token_id) WHERE redeemed_token_id IS NOT NULL`
  yield* sql`CREATE INDEX one_time_auth_person_expires_idx ON one_time_auth_tokens (person_id, expires_at)`
  yield* sql`CREATE INDEX mcp_oauth_codes_person_expires_idx ON mcp_oauth_codes (person_id, expires_at)`
  yield* sql`CREATE INDEX mcp_tokens_person_expires_idx ON mcp_tokens (person_id, expires_at)`
  yield* sql`CREATE INDEX cloud_objects_repo_bytes_idx ON cloud_objects (repo_id) INCLUDE (bytes, execution_trust)`
  yield* sql`CREATE INDEX cloud_objects_untrusted_person_idx ON cloud_objects (created_by_person_id) INCLUDE (bytes)
    WHERE execution_trust = 'untrusted_contributor'`
})
