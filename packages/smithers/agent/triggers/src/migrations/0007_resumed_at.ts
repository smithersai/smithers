/** @since 1.0.0-rc.18 */

import * as Dialect from "@smthrs/database/Dialect"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

/**
 * Keep the most recent disabled-to-enabled transition separately from
 * registration and firing history. Earlier rows retain their existing cursor
 * until the next resume.
 *
 * @category migrations
 * @since 1.0.0-rc.18
 */
export const resumedAt: Effect.Effect<void, unknown, SqlClient.SqlClient> = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE flows_triggers ADD COLUMN resumed_at_ms ${Dialect.integer(sql)}`
})
