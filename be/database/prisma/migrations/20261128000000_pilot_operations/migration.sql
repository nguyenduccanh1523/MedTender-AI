BEGIN;

DO $migration$
DECLARE scope text := current_schema();
BEGIN
  EXECUTE format($sql$
    CREATE FUNCTION %1$I.pilot_job_metrics() RETURNS TABLE(kind text, state text, value bigint)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog AS $body$
      SELECT 'analysis', status::text, count(*) FROM %1$I.analysis_jobs GROUP BY status
      UNION ALL SELECT 'document_parse', status::text, count(*) FROM %1$I.document_parse_jobs GROUP BY status
      UNION ALL SELECT 'requirement_extraction', status::text, count(*) FROM %1$I.extraction_runs GROUP BY status
      UNION ALL SELECT 'report_export', status::text, count(*) FROM %1$I.report_exports GROUP BY status
    $body$
  $sql$, scope);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.pilot_job_metrics() FROM PUBLIC', scope);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.pilot_job_metrics() TO medtender_app', scope);
END $migration$;

COMMIT;
