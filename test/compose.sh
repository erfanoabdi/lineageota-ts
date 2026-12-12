#!/usr/bin/env bash
set -euo pipefail

export OTA_BUILDS_DIR
OTA_BUILDS_DIR=$(mktemp -d)
export OTA_SCAN_SECONDS=1
export OTA_BIND_ADDRESS=127.0.0.1
export OTA_PORT=${OTA_PORT:-3300}
deployment=$(mktemp -d)
chmod 755 "$deployment"
compose=(docker compose --file "$PWD/compose.yaml" --project-directory "$deployment" --project-name "lineageota-test-$$")
cleanup() {
  local status=$?
  if (( status != 0 )); then "${compose[@]}" logs --tail 20; fi
  "${compose[@]}" down --volumes
  rm -rf "$OTA_BUILDS_DIR" "$deployment"
}
trap cleanup EXIT
chmod 755 "$OTA_BUILDS_DIR"
mkdir "$OTA_BUILDS_DIR/full"
archive=test/fixtures/ota.zip
first=lineage-24.0-20261204-nightly-lynx-signed.zip
second=lineage-24.0-20261204-nightly-panther-signed.zip
cp "$archive" "$OTA_BUILDS_DIR/full/$first"
"${compose[@]}" up -d

base="http://127.0.0.1:$OTA_PORT"
feed() {
  curl --fail --silent --show-error --max-time 2 "$base/api/v2/devices/$1/builds"
}
wait_for_build() {
  for attempt in {1..30}; do
    if feed "$1" | jq -e --arg filename "$2" 'any(.[].files[]; .filename == $filename)' >/dev/null; then
      return
    fi
    sleep 1
  done
  echo "Timed out waiting for $2" >&2
  return 1
}

wait_for_build lynx "$first"
curl --fail --silent --show-error "$base/" | grep -Fq '<h1>LineageOTA</h1>'
curl --fail --silent --show-error \
  -H 'X-Forwarded-Host: ota.example' -H 'X-Forwarded-Proto: https' -H 'X-Forwarded-Prefix: /rom' \
  "$base/api/v2/devices/lynx/builds" |
  jq -e --arg url "https://ota.example/rom/builds/full/$first" '.[0].files[0].url == $url' >/dev/null
# Mimic SCP opening the final filename and pausing before it writes the ZIP directory.
head -c 100 "$archive" > "$OTA_BUILDS_DIR/full/$second"
for attempt in {1..4}; do
  test "$(feed panther)" = '[]'
  test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/builds/full/$second")" = 404
  test "$(curl --fail --silent --range 0-3 "$base/builds/full/$first" | od -An -tx1 | tr -d ' \n')" = 504b0304
  sleep 1
done
tail -c +101 "$archive" >> "$OTA_BUILDS_DIR/full/$second"
wait_for_build panther "$second"
rm "$OTA_BUILDS_DIR/full/$first"
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/builds/full/$first")" = 404
for attempt in {1..30}; do
  if [[ "$(feed lynx)" == '[]' ]]; then break; fi
  sleep 0.2
done
test "$(feed lynx)" = '[]'
wait_for_build panther "$second"

# Keep the MongoDB data volume and restart the reader with the hashing worker stopped.
"${compose[@]}" exec -T ota test -s /app/state/local-catalog.json
"${compose[@]}" stop prehash
printf '%s\n' '{"BrandName":"Compose OTA test"}' > "$deployment/lineageota.json"
"${compose[@]}" restart ota
wait_for_build panther "$second"
curl --fail --silent --show-error "$base/" | grep -Fq '<h1>Compose OTA test</h1>'

printf '%s\n' '{"BrandName":"Custom path OTA test"}' > "$deployment/branding.json"
LINEAGEOTA_CONFIG=./branding.json "${compose[@]}" up -d ota
wait_for_build panther "$second"
curl --fail --silent --show-error "$base/" | grep -F '<h1>Custom path OTA test</h1>' >/dev/null
