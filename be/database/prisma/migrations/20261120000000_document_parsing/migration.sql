BEGIN;

CREATE TYPE document_parse_status AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED');

CREATE TABLE document_parse_jobs (
  version_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  status document_parse_status NOT NULL DEFAULT 'QUEUED',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_token uuid,
  leased_until timestamptz,
  error_code text,
  parser_version integer,
  units jsonb,
  flags jsonb,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT document_parse_jobs_version_org_fkey
    FOREIGN KEY (version_id, organization_id)
    REFERENCES document_versions(id, organization_id) ON DELETE CASCADE,
  UNIQUE (version_id, organization_id)
);

CREATE INDEX document_parse_jobs_queue_idx ON document_parse_jobs(status, available_at, leased_until);

CREATE TABLE document_parse_chunks (
  version_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  unit_index integer NOT NULL CHECK (unit_index >= 0),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
  locator jsonb NOT NULL,
  PRIMARY KEY (version_id, ordinal),
  CONSTRAINT document_parse_chunks_job_org_fkey
    FOREIGN KEY (version_id, organization_id)
    REFERENCES document_parse_jobs(version_id, organization_id) ON DELETE CASCADE
);

REVOKE ALL ON document_parse_jobs, document_parse_chunks FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON document_parse_jobs TO medtender_app;
GRANT SELECT, INSERT, DELETE ON document_parse_chunks TO medtender_app;
ALTER TABLE document_parse_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_parse_chunks ENABLE ROW LEVEL SECURITY;

CREATE POLICY document_parse_jobs_scope ON document_parse_jobs FOR ALL TO medtender_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
CREATE POLICY document_parse_chunks_scope ON document_parse_chunks FOR ALL TO medtender_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- The owner can lease work across tenants. The function exposes IDs and attempts only.
DO $migration$
DECLARE schema_name text := current_schema();
BEGIN
  EXECUTE format($fn$
    CREATE FUNCTION %1$I.claim_document_parse_job(requested_token uuid)
    RETURNS TABLE(version_id uuid, organization_id uuid, attempts integer)
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog
    AS $body$
      WITH expired AS (
        UPDATE %1$I.document_parse_jobs SET status = 'FAILED', error_code = 'LEASE_EXPIRED',
          lease_token = NULL, leased_until = NULL, updated_at = now()
        WHERE status = 'PROCESSING' AND leased_until <= now() AND attempts >= 3
      ), next_job AS (
        SELECT j.version_id FROM %1$I.document_parse_jobs j
        WHERE j.attempts < 3 AND (
          (j.status = 'QUEUED' AND j.available_at <= now()) OR
          (j.status = 'PROCESSING' AND j.leased_until <= now())
        )
        ORDER BY j.available_at, j.version_id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE %1$I.document_parse_jobs j SET status = 'PROCESSING', attempts = j.attempts + 1,
        lease_token = requested_token, leased_until = now() + interval '5 minutes', updated_at = now()
      FROM next_job WHERE j.version_id = next_job.version_id
      RETURNING j.version_id, j.organization_id, j.attempts;
    $body$
  $fn$, schema_name);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.claim_document_parse_job(uuid) FROM PUBLIC', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.claim_document_parse_job(uuid) TO medtender_app', schema_name);
END $migration$;

-- Older versions remain downloadable while their source index is built.
INSERT INTO document_parse_jobs (version_id, organization_id)
SELECT v.id, v.organization_id
FROM document_versions v
JOIN file_assets a ON a.id = v.file_asset_id AND a.organization_id = v.organization_id
WHERE v.status = 'READY' AND v.rights_confirmed AND a.scan_status = 'CLEAN'
  AND a.mime_type IN ('application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

COMMIT;
