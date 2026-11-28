BEGIN;

ALTER TABLE tender_lots ADD UNIQUE (id, organization_id, tender_id);
ALTER TABLE tender_items ADD UNIQUE (id, organization_id, lot_id);
ALTER TABLE document_parse_chunks ADD UNIQUE (version_id, ordinal, organization_id);

CREATE TABLE extraction_runs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tender_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  version_id uuid NOT NULL,
  fingerprint text NOT NULL,
  input jsonb NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','COMPLETED','FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  lease_token uuid,
  error_code text,
  flags text[] NOT NULL DEFAULT '{}',
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, fingerprint),
  UNIQUE (id, organization_id, lot_id),
  UNIQUE (id, organization_id, version_id),
  FOREIGN KEY (lot_id, organization_id, tender_id) REFERENCES tender_lots(id, organization_id, tender_id) ON DELETE RESTRICT,
  FOREIGN KEY (version_id, organization_id) REFERENCES document_parse_jobs(version_id, organization_id) ON DELETE RESTRICT
);
CREATE INDEX extraction_runs_queue_idx ON extraction_runs(status, available_at, leased_until);
CREATE INDEX extraction_runs_lot_idx ON extraction_runs(organization_id, tender_id, lot_id, created_at DESC);

CREATE TABLE requirements (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  extraction_run_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  tender_item_id uuid,
  requirement_no integer NOT NULL CHECK (requirement_no > 0),
  scope text NOT NULL,
  raw_text text NOT NULL CHECK (length(raw_text) BETWEEN 1 AND 4000),
  rule jsonb NOT NULL,
  CHECK ((scope = 'ITEM' AND tender_item_id IS NOT NULL) OR (scope = 'LOT_GLOBAL' AND tender_item_id IS NULL)),
  UNIQUE (extraction_run_id, requirement_no),
  UNIQUE (id, organization_id),
  UNIQUE (id, organization_id, extraction_run_id),
  FOREIGN KEY (extraction_run_id, organization_id, lot_id) REFERENCES extraction_runs(id, organization_id, lot_id) ON DELETE CASCADE,
  FOREIGN KEY (tender_item_id, organization_id, lot_id) REFERENCES tender_items(id, organization_id, lot_id) ON DELETE RESTRICT
);

CREATE TABLE requirement_sources (
  requirement_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  extraction_run_id uuid NOT NULL,
  version_id uuid NOT NULL,
  ordinal integer NOT NULL,
  PRIMARY KEY (requirement_id, version_id, ordinal),
  FOREIGN KEY (requirement_id, organization_id, extraction_run_id) REFERENCES requirements(id, organization_id, extraction_run_id) ON DELETE CASCADE,
  FOREIGN KEY (extraction_run_id, organization_id, version_id) REFERENCES extraction_runs(id, organization_id, version_id) ON DELETE CASCADE,
  FOREIGN KEY (version_id, ordinal, organization_id) REFERENCES document_parse_chunks(version_id, ordinal, organization_id) ON DELETE RESTRICT
);

CREATE TABLE requirement_corrections (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  rule jsonb NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (requirement_id, revision),
  FOREIGN KEY (requirement_id, organization_id) REFERENCES requirements(id, organization_id) ON DELETE CASCADE
);

DO $migration$
DECLARE name text;
DECLARE schema_name text := current_schema();
BEGIN
  FOREACH name IN ARRAY ARRAY['extraction_runs', 'requirements', 'requirement_sources', 'requirement_corrections']
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', schema_name, name);
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC', schema_name, name);
    EXECUTE format('GRANT SELECT, INSERT ON %I.%I TO medtender_app', schema_name, name);
    EXECUTE format(
      'CREATE POLICY extraction_tenant ON %I.%I FOR ALL TO medtender_app
       USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
       WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', schema_name, name);
  END LOOP;
  EXECUTE format('GRANT UPDATE ON %I.extraction_runs TO medtender_app', schema_name);
  EXECUTE format($fn$
    CREATE FUNCTION %1$I.claim_extraction_run(requested_token uuid)
    RETURNS TABLE(id uuid, organization_id uuid, attempts integer)
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS $body$
      WITH expired AS (
        UPDATE %1$I.extraction_runs e SET status = 'FAILED', error_code = 'LEASE_EXPIRED',
          lease_token = NULL, leased_until = NULL, updated_at = now()
        WHERE e.status = 'RUNNING' AND e.leased_until <= now() AND e.attempts >= 3
      ), next_job AS (
        SELECT j.id FROM %1$I.extraction_runs j WHERE requested_token IS NOT NULL AND j.attempts < 3
          AND ((j.status = 'QUEUED' AND j.available_at <= now()) OR
               (j.status = 'RUNNING' AND j.leased_until <= now()))
        ORDER BY j.available_at, j.id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE %1$I.extraction_runs e SET status = 'RUNNING', attempts = e.attempts + 1,
        lease_token = requested_token, leased_until = now() + interval '5 minutes', updated_at = now()
      FROM next_job WHERE e.id = next_job.id
      RETURNING e.id, e.organization_id, e.attempts;
    $body$
  $fn$, schema_name);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.claim_extraction_run(uuid) FROM PUBLIC', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.claim_extraction_run(uuid) TO medtender_app', schema_name);
END $migration$;
COMMIT;
