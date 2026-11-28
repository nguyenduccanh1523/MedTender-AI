#!/usr/bin/env bash
set -euo pipefail
source_project=${1:?Pass source medtender-pilot-* project}
source_env=${2:?Pass source env file}
target_project=${3:?Pass a fresh medtender-pilot-* destination project}
target_env=${4:?Pass destination env file with a separate port}
for project in "$source_project" "$target_project"; do
  case "$project" in medtender-pilot-*) ;; *) exit 2;; esac
done
if [[ "$target_project" == "$source_project" ]] ||
  docker volume inspect "${target_project}_postgres-data" >/dev/null 2>&1 ||
  docker volume inspect "${target_project}_vault" >/dev/null 2>&1; then
  echo "Restore requires a fresh project with independent volumes." >&2; exit 2
fi
root=$(cd "$(dirname "$0")/../../.." && pwd)
config="$root/be/infra/compose.staging.yaml"
source_stack=(docker compose -p "$source_project" --env-file "$source_env" -f "$config")
target_stack=(docker compose -p "$target_project" --env-file "$target_env" -f "$config")
umask 077
backup=$(mktemp -d)
source_paused=0
cleanup() {
  if ((source_paused)); then
    "${source_stack[@]}" start api worker fe >&2 || true
  fi
  rm -rf "$backup"
}
trap cleanup EXIT
manifest_sql="
  SELECT object_key, sha256, size_bytes FROM medtender.file_assets WHERE scan_status='CLEAN'
  UNION ALL
  SELECT object_key, sha256, size_bytes FROM medtender.report_exports WHERE status='READY'
  ORDER BY 1"
manifest() {
  "$@" exec -T postgres psql -XAt -F "$(printf '\t')" -U medtender_migrator -d medtender -v ON_ERROR_STOP=1 -c "$manifest_sql"
}
source_paused=1
snapshot_start=$SECONDS
"${source_stack[@]}" stop fe api worker
"${source_stack[@]}" exec -T postgres pg_dump -U medtender_migrator -Fc --no-owner -d medtender > "$backup/database.dump"
"${source_stack[@]}" run --rm --no-deps -T --entrypoint tar api -C /vault -cf - . > "$backup/vault.tar"
manifest "${source_stack[@]}" > "$backup/objects.tsv"
test -s "$backup/objects.tsv"
"${source_stack[@]}" start api worker fe
source_paused=0
echo "Consistent database and vault snapshot in $((SECONDS - snapshot_start))s."
(cd "$backup" && shasum -a 256 database.dump vault.tar objects.tsv > checksums && shasum -a 256 -c checksums)
restore_start=$SECONDS
"${target_stack[@]}" up -d --wait postgres
"${target_stack[@]}" exec -T postgres pg_restore -U medtender_migrator -d medtender --no-owner --exit-on-error < "$backup/database.dump"
"${target_stack[@]}" run --rm --no-deps -T --entrypoint tar api -xf - -C /vault < "$backup/vault.tar"
manifest "${target_stack[@]}" > "$backup/restored.tsv"
cmp "$backup/objects.tsv" "$backup/restored.tsv"
"${target_stack[@]}" up -d --wait --wait-timeout 120
"${target_stack[@]}" exec -T api node -e "$(cat "$root/be/infra/staging/verify-vault.cjs")" < "$backup/restored.tsv"
"${target_stack[@]}" exec -T postgres psql -XAt -U medtender_migrator -d medtender -v ON_ERROR_STOP=1 -c \
  "SELECT 'organizations=' || count(*) FROM medtender.organizations; SELECT 'approved_runs=' || count(DISTINCT run_id) FROM medtender.analysis_review_events WHERE action='APPROVED';"
echo "Restore verified in $((SECONDS - restore_start))s."
