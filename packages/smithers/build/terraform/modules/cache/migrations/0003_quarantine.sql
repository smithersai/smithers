-- Forward migration from schema version 2 to 3: adds action-cache quarantine.
--
-- Fresh Docker initializations run 0001_initial.sql, 0002_cobuild_leases.sql
-- and this file from /docker-entrypoint-initdb.d in lexical order. Managed
-- Postgres instances running schema version 2 apply this file directly without
-- discarding cached action entries or artifacts.

BEGIN;

ALTER TABLE smithers_build_cache_schema
  DROP CONSTRAINT smithers_build_cache_schema_schema_version_check;

UPDATE smithers_build_cache_schema
SET schema_version = 3
WHERE singleton = true
  AND schema_version = 2;

ALTER TABLE smithers_build_cache_schema
  ADD CONSTRAINT smithers_build_cache_schema_schema_version_check
  CHECK (schema_version = 3);

-- A durable tombstone per quarantined action key.
--
-- `DELETE /ac/{keyDigest}?quarantine=1` inserts the tombstone before it
-- deletes the entry, in one transaction under the key's publication lock. From
-- the tombstone on, a read of the key misses and a publication of it is
-- refused (410 KEY_QUARANTINED), so a delayed writer holding the suspect result
-- cannot publish it again. Tombstones are never released: a suspect key stays
-- fenced, and the work it named gets a new key when its inputs change.
CREATE TABLE smithers_build_cache_quarantine (
  key_digest     text        PRIMARY KEY CHECK (
    octet_length(key_digest) BETWEEN 1 AND 512
    AND key_digest !~ '[[:cntrl:]]'
  ),
  quarantined_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
