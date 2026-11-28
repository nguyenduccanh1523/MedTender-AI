#!/usr/bin/env bash
set -euo pipefail
project="${1:?Pass a medtender-pilot-* project name}"
env_file="${2:?Pass the disposable environment file}"
: "${PILOT_E2E_PASSWORD:?Set a synthetic account password}"
case "$project" in medtender-pilot-*) ;; *) echo 'Refusing to seed outside a pilot drill project.' >&2; exit 1;; esac
root=$(cd "$(dirname "$0")/../../.." && pwd)
compose=(docker compose -p "$project" --env-file "$env_file" -f "$root/be/infra/compose.staging.yaml")
export DEMO_SEED_PASSWORD="$PILOT_E2E_PASSWORD"
"${compose[@]}" run --rm --no-deps -e DEMO_SEED_PASSWORD -w /app/be/api migrate sh -ec \
  'node -r ts-node/register src/scripts/demo-seed.ts >/dev/null && node -r ts-node/register ../infra/staging/seed-e2e.ts'
