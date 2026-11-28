#!/usr/bin/env bash
set -euo pipefail
project=${1:?Pass a new medtender-pilot-* project name}
env_file=${2:?Pass the drill environment file}
case "$project" in medtender-pilot-*) ;; *) exit 2;; esac
root=$(cd "$(dirname "$0")/../../.." && pwd)
compose=(docker compose -p "$project" --env-file "$env_file" -f "$root/be/infra/compose.staging.yaml")
if docker volume inspect "${project}_postgres-data" >/dev/null 2>&1; then
  echo "Use a new drill project with an empty database." >&2; exit 2
fi
psql() {
  "${compose[@]}" exec -T postgres psql -XAt -U medtender_migrator -d medtender -v ON_ERROR_STOP=1 "$@"
}
"${compose[@]}" up -d --wait postgres
"${compose[@]}" run --rm -T --no-deps migrate sh -ec '
  for migration in prisma/migrations/20*/; do
    name=$(basename "$migration")
    if [ "${name%%_*}" -ge 20261128000000 ]; then mv "$migration" /tmp/; fi
  done
  node ../node_modules/prisma/build/index.js migrate deploy
'
before=$(psql -c 'SELECT count(*) FROM medtender._prisma_migrations WHERE finished_at IS NOT NULL')
psql <<'SQL'
INSERT INTO medtender.organizations(id, slug, name)
VALUES ('00000000-0000-4000-8000-000000000011', 'pilot-upgrade-sentinel', 'Synthetic upgrade sentinel');
SQL
"${compose[@]}" run --rm -T --no-deps migrate
after=$(psql -c 'SELECT count(*) FROM medtender._prisma_migrations WHERE finished_at IS NOT NULL')
test "$after" -gt "$before"
test "$(psql -c "SELECT slug FROM medtender.organizations WHERE id='00000000-0000-4000-8000-000000000011'")" = pilot-upgrade-sentinel
test "$(psql -c "SELECT count(*) FROM pg_extension WHERE extname='vector'")" = 1
test "$(psql -c "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='medtender.tenders'::regclass")" = t
test "$(psql -c "SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname='medtender_app'")" = t
test "$(psql -c 'SET ROLE medtender_app; SELECT count(*) FROM medtender.tenders;' | tail -1)" = 0
printf 'Upgrade verified. Migrations %s -> %s, sentinel retained, vector and RLS verified.\n' "$before" "$after"
