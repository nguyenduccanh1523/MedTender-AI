#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
before=$(mktemp -d)
trap 'rm -rf "$before"' EXIT
cp be/contracts/openapi.json be/contracts/src/api.d.ts "$before"
pnpm -C be db:generate
pnpm -C be contracts:generate
cmp "$before/openapi.json" be/contracts/openapi.json
cmp "$before/api.d.ts" be/contracts/src/api.d.ts
pnpm -C be lint
pnpm -C be typecheck
pnpm -C be test
pnpm -C be build
