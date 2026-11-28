BEGIN;

CREATE TABLE analysis_runs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  tender_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  extraction_run_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  snapshot jsonb NOT NULL,
  snapshot_hash text NOT NULL,
  pair_count integer NOT NULL CHECK (pair_count BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, organization_id),
  UNIQUE(id, organization_id, lot_id),
  FOREIGN KEY (lot_id, organization_id, tender_id) REFERENCES tender_lots(id, organization_id, tender_id),
  FOREIGN KEY (extraction_run_id, organization_id, lot_id) REFERENCES extraction_runs(id, organization_id, lot_id)
);
CREATE INDEX analysis_runs_org_tender_idx ON analysis_runs(organization_id, tender_id, created_at DESC);
CREATE INDEX analysis_runs_org_recent_idx ON analysis_runs(organization_id, created_at DESC);

CREATE TABLE analysis_input_documents (
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  version_id uuid NOT NULL,
  PRIMARY KEY (run_id, version_id),
  FOREIGN KEY (run_id, organization_id) REFERENCES analysis_runs(id, organization_id),
  FOREIGN KEY (version_id, organization_id) REFERENCES document_versions(id, organization_id)
);

CREATE TABLE analysis_candidates (
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  item_id uuid NOT NULL,
  product_version_id uuid NOT NULL,
  PRIMARY KEY (run_id, item_id, product_version_id),
  FOREIGN KEY (run_id, organization_id, lot_id) REFERENCES analysis_runs(id, organization_id, lot_id),
  FOREIGN KEY (item_id, organization_id, lot_id) REFERENCES tender_items(id, organization_id, lot_id),
  FOREIGN KEY (product_version_id, organization_id) REFERENCES product_versions(id, organization_id)
);

CREATE TABLE analysis_jobs (
  id uuid PRIMARY KEY,
  run_id uuid UNIQUE NOT NULL,
  organization_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','READY','FAILED','CANCELLED')),
  stage text NOT NULL DEFAULT 'QUEUED' CHECK(stage IN ('QUEUED','VERIFYING_SNAPSHOT','PREPARING_PAIRS','READY')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  lease_token uuid,
  leased_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  cancel_requested_at timestamptz,
  manifest jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, organization_id),
  UNIQUE(run_id, organization_id),
  FOREIGN KEY (run_id, organization_id) REFERENCES analysis_runs(id, organization_id)
);
CREATE INDEX analysis_jobs_org_status_idx ON analysis_jobs(organization_id, status, updated_at DESC);
CREATE INDEX analysis_jobs_expiry_idx ON analysis_jobs(leased_until) WHERE status = 'RUNNING';

CREATE TABLE analysis_request_keys (
  organization_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  request_key text NOT NULL,
  request_hash text NOT NULL,
  run_id uuid NOT NULL,
  PRIMARY KEY (organization_id, actor_user_id, request_key),
  FOREIGN KEY (run_id, organization_id) REFERENCES analysis_runs(id, organization_id)
);

CREATE TABLE analysis_outbox (
  job_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  sent_at timestamptz,
  UNIQUE(job_id, organization_id),
  FOREIGN KEY(job_id, organization_id) REFERENCES analysis_jobs(id, organization_id)
);
CREATE INDEX analysis_outbox_available_idx ON analysis_outbox(available_at);

DO $migration$
DECLARE table_name text;
DECLARE schema_name text := current_schema();
BEGIN
  FOREACH table_name IN ARRAY ARRAY['analysis_runs','analysis_input_documents','analysis_candidates',
    'analysis_jobs','analysis_request_keys','analysis_outbox']
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', schema_name, table_name);
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC', schema_name, table_name);
    EXECUTE format('GRANT SELECT, INSERT ON %I.%I TO medtender_app', schema_name, table_name);
    EXECUTE format('CREATE POLICY analysis_tenant ON %I.%I FOR ALL TO medtender_app
       USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
       WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)',
       schema_name, table_name);
  END LOOP;
  EXECUTE format('GRANT UPDATE ON %I.analysis_jobs, %I.analysis_outbox TO medtender_app', schema_name, schema_name);

  EXECUTE format($fn$
    CREATE FUNCTION %1$I.claim_analysis_dispatches(requested_token uuid)
    RETURNS TABLE(job_id uuid, organization_id uuid, attempt integer)
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS $body$
      WITH expired AS (
        UPDATE %1$I.analysis_jobs j
        SET status = CASE WHEN j.cancel_requested_at IS NULL THEN 'FAILED' ELSE 'CANCELLED' END,
          error_code = CASE WHEN j.cancel_requested_at IS NULL THEN 'LEASE_EXPIRED' END,
          lease_token = NULL, leased_until = NULL, updated_at = now()
        WHERE j.status = 'RUNNING' AND j.leased_until <= now()
          AND (j.attempts >= 3 OR j.cancel_requested_at IS NOT NULL)
      ), next_dispatch AS (
        SELECT o.job_id, j.attempts + 1 AS next_attempt
        FROM %1$I.analysis_outbox o
        JOIN %1$I.analysis_jobs j ON j.id = o.job_id AND j.organization_id = o.organization_id
        WHERE requested_token IS NOT NULL AND o.available_at <= now()
          AND (o.leased_until IS NULL OR o.leased_until <= now())
          AND j.cancel_requested_at IS NULL AND j.attempts < 3
          AND ((j.status = 'QUEUED' AND j.available_at <= now()) OR
            (j.status = 'RUNNING' AND j.leased_until <= now()))
        ORDER BY o.available_at, o.job_id LIMIT 8 FOR UPDATE OF o SKIP LOCKED
      )
      UPDATE %1$I.analysis_outbox o SET lease_token = requested_token, leased_until = now() + interval '30 seconds'
      FROM next_dispatch nd WHERE o.job_id = nd.job_id
      RETURNING o.job_id, o.organization_id, nd.next_attempt;
    $body$
  $fn$, schema_name);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.claim_analysis_dispatches(uuid) FROM PUBLIC', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.claim_analysis_dispatches(uuid) TO medtender_app', schema_name);
END $migration$;
COMMIT;
