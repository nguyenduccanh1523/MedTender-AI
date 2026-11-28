#!/usr/bin/env bash
set -euo pipefail
tag=${1:?Pass the built image tag}
dir=$(mktemp -d)
chmod 700 "$dir"
trap 'rm -rf "$dir"' EXIT
status=0
for service in fe api worker ai migrate; do
  name="medtender-$service:$tag"
  echo "Scanning $name"
  docker image save --output "$dir/image.tar" "$name"
  docker run --rm -v "$dir:/input:ro" -v medtender-trivy-cache:/root/.cache/trivy aquasec/trivy:0.76.2 \
    image --input /input/image.tar --scanners vuln,secret --severity HIGH,CRITICAL --exit-code 1 --timeout 8m || status=1
  rm "$dir/image.tar"
done
exit "$status"
