#!/bin/sh
# Run inside the disposable, network-none Docker container only.
set -eu
test "$BENCH_ISOLATED" = 1
test -f /.dockerenv
test -z "$(awk 'NR > 1 {print $1}' /proc/net/route)"
net_tool() { /net/ld-musl-x86_64.so.1 --library-path /net "/net/$@"; }
net_tool ip link set lo mtu 1500
net_tool ethtool -K lo tso off gso off gro off
net_tool ip link show lo >&2
net_tool ethtool -k lo | grep -E '^(tcp-segmentation|generic-(segmentation|receive))-offload:' >&2
/node --version >&2
n=${START:-0}
end=$((n + ${ROUNDS:-6}))
failed=0
while [ "$n" -lt "$end" ]; do
  for mode in ${MODES:-raw lan wan far many jitter weak break}; do
    # All six permutations. "free" is Remote with the host pacer omitted.
    case $((n % 6)) in
      0) order="own remote free" ;;
      1) order="free remote own" ;;
      2) order="remote own free" ;;
      3) order="free own remote" ;;
      4) order="own free remote" ;;
      5) order="remote free own" ;;
    esac
    for variant in $order; do
      if [ "$variant" = free ] && { [ "$mode" = break ] || [ "$mode" = weak ]; }; then continue; fi
      echo "$(date -u +%T) $n $mode $variant" >&2
      if ! /node /bench.cjs "$mode" "$variant" "$n"; then
        echo "failed $n $mode $variant" >&2
        failed=1
      fi
    done
  done
  n=$((n + 1))
done
exit "$failed"
