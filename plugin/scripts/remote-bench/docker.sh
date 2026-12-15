#!/bin/sh
set -eu
src=$(cd "$(dirname "$0")" && pwd)
base=$(cd "$1" && pwd)
docker run --rm --network none --cap-add NET_ADMIN --read-only --tmpfs /tmp --security-opt=no-new-privileges \
  -v "$base/net:/net:ro" -v "$base/package/bin/node:/node:ro" \
  -v "$base/runner.cjs:/bench.cjs:ro" -v "$src/matrix.sh:/matrix.sh:ro" \
  -e BENCH_ISOLATED=1 -e "START=${START:-0}" -e "ROUNDS=${ROUNDS:-6}" -e "MODES=${MODES:-}" \
  node:22-bookworm-slim sh /matrix.sh
