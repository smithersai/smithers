-- Trust-scoped quarantine of suspect action-cache keys. A quarantined key is
-- fenced before its row is deleted: every read answers a miss and every
-- publication is refused while the tombstone exists, so a delayed writer that
-- ran against a poisoned entry cannot republish it after the delete. Keys are
-- already partitioned by trust domain (a publish namespace prefixes the key),
-- so a tombstone fences only its own partition. Tombstones are never swept.
CREATE TABLE smithers_build_cache_quarantine (
  key_digest     TEXT PRIMARY KEY CHECK (
    typeof(key_digest) = 'text'
    AND length(key_digest) > 0
    AND length(CAST(key_digest AS BLOB)) <= 512
  ),
  quarantined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
