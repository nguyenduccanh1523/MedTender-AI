BEGIN;

ALTER TABLE analysis_runs ADD CONSTRAINT analysis_runs_id_org_extraction_key
  UNIQUE (id, organization_id, extraction_run_id);
ALTER TABLE analysis_candidates ADD CONSTRAINT analysis_candidates_run_item_product_org_key
  UNIQUE (run_id, item_id, product_version_id, organization_id);

ALTER TABLE analysis_jobs DROP CONSTRAINT analysis_jobs_status_check, DROP CONSTRAINT analysis_jobs_stage_check;
ALTER TABLE analysis_jobs
  ADD CONSTRAINT analysis_jobs_status_check CHECK (status IN
    ('QUEUED','RUNNING','READY','REVIEW_REQUIRED','FAILED','CANCELLED')),
  ADD CONSTRAINT analysis_jobs_stage_check CHECK (stage IN
    ('QUEUED','VERIFYING_SNAPSHOT','PREPARING_PAIRS','READY','MATCHING','REVIEW_REQUIRED')),
  ADD COLUMN completed_pairs integer NOT NULL DEFAULT 0 CHECK (completed_pairs BETWEEN 0 AND 10000),
  ADD COLUMN matching_summary jsonb;

CREATE TABLE analysis_matches (
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  extraction_run_id uuid NOT NULL,
  item_id uuid NOT NULL,
  product_version_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 10000),
  status text NOT NULL CHECK (status IN ('PASS','FAIL','UNKNOWN','NEEDS_REVIEW')),
  payload jsonb NOT NULL,
  PRIMARY KEY (run_id, item_id, product_version_id, requirement_id),
  CONSTRAINT analysis_matches_run_position_key UNIQUE (run_id, position),
  FOREIGN KEY (run_id, organization_id, extraction_run_id)
    REFERENCES analysis_runs(id, organization_id, extraction_run_id),
  FOREIGN KEY (run_id, item_id, product_version_id, organization_id)
    REFERENCES analysis_candidates(run_id, item_id, product_version_id, organization_id),
  FOREIGN KEY (requirement_id, organization_id, extraction_run_id)
    REFERENCES requirements(id, organization_id, extraction_run_id)
);
CREATE INDEX analysis_matches_run_status_position_idx ON analysis_matches(run_id, status, position);
CREATE INDEX analysis_matches_run_item_position_idx ON analysis_matches(run_id, item_id, position);
ALTER TABLE analysis_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON analysis_matches FROM PUBLIC;
GRANT SELECT, INSERT ON analysis_matches TO medtender_app;
CREATE POLICY analysis_match_tenant ON analysis_matches FOR ALL TO medtender_app
  USING (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Pick up prepared Step 08 runs without rewriting their pinned snapshots.
WITH reset_jobs AS (
  UPDATE analysis_jobs SET status = 'QUEUED', stage = 'QUEUED', attempts = 0,
    available_at = now(), updated_at = now(), lease_token = NULL, leased_until = NULL
  WHERE status = 'READY'
  RETURNING id
)
UPDATE analysis_outbox SET available_at = now(), lease_token = NULL, leased_until = NULL
WHERE job_id IN (SELECT id FROM reset_jobs);

COMMIT;
