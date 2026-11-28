#!/usr/bin/env bash
set -euo pipefail
project=${1:?Pass a medtender-pilot-* rehearsal project}
env_file=${2:?Pass the staging environment file}
previous=${3:?Pass the assessed previous release tag}
case "$project" in medtender-pilot-*) ;; *) exit 2;; esac
root=$(cd "$(dirname "$0")/../../.." && pwd)
compose=(docker compose -p "$project" --env-file "$env_file" -f "$root/be/infra/compose.staging.yaml")
for service in fe api worker ai; do
  docker image inspect "medtender-$service:$previous" >/dev/null
done

# Keep the migrated schema intact. An approved compatibility test must precede this switch.
"${compose[@]}" stop fe api worker
if ! IMAGE_TAG="$previous" "${compose[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 90 ai api worker fe; then
  echo "Previous release failed readiness. Restarting the release configured in the environment file." >&2
  "${compose[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 90 ai api worker fe
  exit 1
fi
echo "Previous app images are ready. Re-run authenticated reads and verify the queue before ending maintenance."
