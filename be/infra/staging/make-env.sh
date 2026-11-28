#!/usr/bin/env bash
set -euo pipefail
file=${1:?Pass a new environment file outside the repository}
port=${2:-3300}
tag=${3:-pilot-local}
[[ "$port" =~ ^[0-9]{4,5}$ && "$port" != 3000 && "$tag" =~ ^[[:alnum:]_][[:alnum:]_.-]*$ ]] || exit 2
umask 077
set -o noclobber
{
  for key in POSTGRES_PASSWORD MEDTENDER_APP_PASSWORD REDIS_PASSWORD AUTH_JWT_SECRET DOCUMENT_PARSER_TOKEN OPERATIONS_TOKEN PILOT_E2E_PASSWORD; do
    printf '%s=%s\n' "$key" "$(openssl rand -hex 32)"
  done
  printf 'APP_ORIGIN=http://127.0.0.1:%s\nFE_PORT=%s\nIMAGE_TAG=%s\nMEDTENDER_PILOT=0\n' "$port" "$port" "$tag"
} > "$file"
