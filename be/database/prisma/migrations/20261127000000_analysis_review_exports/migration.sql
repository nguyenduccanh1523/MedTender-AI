BEGIN;

ALTER TABLE analysis_runs ADD COLUMN parent_run_id uuid,
  ADD CONSTRAINT analysis_runs_revision_parent_fk FOREIGN KEY (parent_run_id, organization_id, lot_id)
  REFERENCES analysis_runs(id, organization_id, lot_id);

ALTER TABLE analysis_jobs DROP CONSTRAINT analysis_jobs_status_check;
ALTER TABLE analysis_jobs
  ADD CONSTRAINT analysis_jobs_status_check CHECK (status IN
    ('QUEUED','RUNNING','READY','REVIEW_REQUIRED','APPROVED','CHANGES_REQUESTED','FAILED','CANCELLED')),
  ADD COLUMN review_revision integer NOT NULL DEFAULT 0 CHECK (review_revision >= 0);

CREATE TABLE analysis_review_events (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('SUBMITTED','OVERRIDDEN','APPROVED','CHANGES_REQUESTED')),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  actor_name text NOT NULL,
  actor_role text NOT NULL,
  reason text NOT NULL,
  position integer,
  override_status text CHECK (override_status IN ('PASS','FAIL','UNKNOWN','NEEDS_REVIEW')),
  evidence jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT analysis_review_events_run_revision_key UNIQUE (run_id, revision),
  FOREIGN KEY (run_id, organization_id) REFERENCES analysis_runs(id, organization_id),
  FOREIGN KEY (run_id, position) REFERENCES analysis_matches(run_id, position),
  CHECK ((action = 'OVERRIDDEN' AND position IS NOT NULL AND override_status IS NOT NULL AND evidence IS NOT NULL)
         OR (action <> 'OVERRIDDEN' AND position IS NULL AND override_status IS NULL AND evidence IS NULL))
);
CREATE UNIQUE INDEX analysis_review_one_submission_idx ON analysis_review_events(run_id) WHERE action='SUBMITTED';
CREATE UNIQUE INDEX analysis_review_one_decision_idx ON analysis_review_events(run_id)
  WHERE action IN ('APPROVED','CHANGES_REQUESTED');

CREATE TABLE report_exports (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  requested_by_user_id uuid NOT NULL REFERENCES users(id),
  format text NOT NULL CHECK (format IN ('PDF','XLSX')),
  kind text NOT NULL CHECK (kind IN ('DRAFT','APPROVED')),
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','READY','FAILED')),
  review_revision integer NOT NULL CHECK (review_revision >= 0),
  snapshot jsonb NOT NULL,
  object_key text,
  sha256 text,
  size_bytes bigint,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  error_code text,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, organization_id) REFERENCES analysis_runs(id, organization_id),
  CONSTRAINT report_exports_request_key UNIQUE (run_id, requested_by_user_id, format, kind, review_revision),
  CHECK ((status = 'READY') = (object_key IS NOT NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL))
);
CREATE INDEX report_exports_queue_idx ON report_exports(status, available_at, leased_until);
CREATE INDEX report_exports_run_idx ON report_exports(run_id, created_at DESC);

DO $migration$
DECLARE name text;
DECLARE schema_name text := current_schema();
BEGIN
  FOREACH name IN ARRAY ARRAY['analysis_review_events', 'report_exports'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', schema_name, name);
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC', schema_name, name);
    EXECUTE format('GRANT SELECT, INSERT ON %I.%I TO medtender_app', schema_name, name);
    EXECUTE format('CREATE POLICY tenant_scope ON %I.%I FOR ALL TO medtender_app
      USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)
      WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', schema_name, name);
  END LOOP;
  EXECUTE format('GRANT UPDATE ON %I.report_exports TO medtender_app', schema_name);

  -- Do not rely on the membership role read at the start of the HTTP request.
  EXECUTE format($fn$
    CREATE FUNCTION %1$I.lock_review_membership() RETURNS text
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS $body$
      SELECT m.role::text
      FROM %1$I.organization_memberships m JOIN %1$I.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid
        AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'ACTIVE' AND o.status = 'ACTIVE'
      FOR SHARE OF m, o
    $body$
  $fn$, schema_name);

  EXECUTE format($fn$
    CREATE FUNCTION %1$I.claim_report_export(token uuid)
    RETURNS TABLE(id uuid, organization_id uuid, attempts int)
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog AS $body$
      WITH expired AS (
        UPDATE %1$I.report_exports r SET status = 'FAILED', error_code = 'LEASE_EXPIRED',
          lease_token = NULL, leased_until = NULL, updated_at = now()
        WHERE r.status = 'RUNNING' AND r.attempts >= 3 AND r.leased_until <= now()
      ), candidate AS (
        SELECT r.id FROM %1$I.report_exports r
        WHERE token IS NOT NULL AND r.attempts < 3 AND (
          (r.status = 'QUEUED' AND r.available_at <= now()) OR
          (r.status = 'RUNNING' AND r.leased_until <= now()))
        ORDER BY r.available_at,r.id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE %1$I.report_exports r SET status = 'RUNNING', attempts = r.attempts + 1,
        lease_token = token, leased_until = now() + interval '3 minutes', updated_at = now(), error_code = NULL
      FROM candidate WHERE r.id = candidate.id
      RETURNING r.id, r.organization_id, r.attempts;
    $body$
  $fn$, schema_name);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.lock_review_membership() FROM PUBLIC', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.lock_review_membership() TO medtender_app', schema_name);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.claim_report_export(uuid) FROM PUBLIC', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.claim_report_export(uuid) TO medtender_app', schema_name);
END $migration$;
COMMIT;
