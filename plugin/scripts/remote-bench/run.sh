#!/bin/sh
# Run from a prepared checkout. Never operate on the host's network interfaces.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$src/../../.." && pwd)
ref=$(cd "${1:?expected a built Remote checkout}" && pwd)
out=$(mktemp -d "${TMPDIR:-/tmp}/relay-bench.XXXXXXXX")
cd "$out"
out=$(pwd -P)
echo "Output $out"
test "$(node -p 'process.arch')" = x64
test "$(git -C "$ref" rev-parse HEAD)" = 5420cdce11feeef9a7a667c8b58e30b499e68fd2
cpfile="$root/server/owndsh-modules/owndsh-enterprise/target/surefire-reports/TEST-com.owndsh.enterprise.remote.RemoteMeshTest.xml"
test -f "$cpfile"
cp=$(python3 -c 'import sys, xml.etree.ElementTree as e; print(e.parse(sys.argv[1]).find(".//property[@name=\x27java.class.path\x27]").get("value"))' "$cpfile")
javac -proc:none -cp "$cp" -d . "$src/BenchGateway.java"
node "$src/build.mjs" "$ref" "$out/runner.cjs"
node "$src/build-gateway.mjs" "$ref" "$out/gateway.mjs"
mkdir rtc
cp "$root/plugin/packages/bundle/lib/peer-native.js" rtc
ln -s "$root/plugin/packages/bundle/node_modules" rtc/node_modules
echo '{"type":"module"}' >rtc/package.json
node "$src/build-gateway.mjs" "$ref" "$out/rtc/rtc.mjs" rtc

# Use the same runtime as on the host, even if the container image is older.
pkg=$(npm pack node-linux-x64@24.22.3 --silent)
expected='KHsob+Fv9YerATvYujMbiyJqnRCvLtrcr/eTNqRqiOSGp97EOiRP1yP47+knGgQ/xnc3XY8xzkW587dlZzNqRA=='
test "$(openssl dgst -sha512 -binary "$pkg" | openssl base64 -A)" = "$expected"
tar xzf "$pkg" package/bin/node
mkdir net
docker run --rm -v "$out/net:/out" redis:8-alpine sh -ec '
  apk add --no-cache iproute2-tc iproute2-minimal ethtool
  cd /out
  cp /sbin/tc /sbin/ip "$(command -v ethtool)" /lib/ld-musl-x86_64.so.1 .
  for util in ./tc ./ip ./ethtool; do
    ldd "$util" | awk "/=>/{print \$3}" | xargs -I{} cp -L {} .
  done'
node "$src/../remote-relay-compare.mjs" "$ref" >loop.ndjson
node runner.cjs soak own 7200 >own-soak.ndjson &
own=$!
node runner.cjs soak remote 7200 >remote-soak.ndjson &
remote=$!
trap 'kill "$own" "$remote" 2>/dev/null || true' EXIT
START=0 MODES='' ROUNDS=6 sh "$src/docker.sh" "$out" >matrix.jsonl 2>matrix.log
export BENCH_CLASSPATH=".:$cp"
LEG_MS=0 ROUNDS=6 node gateway.mjs >gateway.jsonl
ROUNDS=6 node rtc/rtc.mjs >rtc.jsonl
LEG_MS=0 ROUNDS=12 node gateway.mjs >stages.jsonl
LEG_MS=12 ROUNDS=6 node gateway.mjs >delayed.jsonl
START=6 ROUNDS=24 MODES=weak sh "$src/docker.sh" "$out" >loss.jsonl 2>loss.log
wait "$own"
wait "$remote"
trap - EXIT
python3 "$src/summary.py" "$out" >tables.md
echo "Complete $out/tables.md"
