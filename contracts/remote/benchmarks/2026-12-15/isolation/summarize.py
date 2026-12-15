"""Validate complete trials and report per-round medians in milliseconds."""
import json
import math
from pathlib import Path
from statistics import median


def rows(name):
    return list(map(json.loads, Path(__file__).with_name(name + ".jsonl").read_text().splitlines()))


def trials(name, count, size):
    data = rows(name)
    assert len(data) == count * 2
    assert {(r["n"], r["variant"]) for r in data} == {(n, v) for n in range(count) for v in ("own", "remote")}
    for r in data:
        assert r["ok"] and r["calls"] == 145 and len(r["mixed"]) == len(r["idle"]) == 24
        assert math.isclose(r["ms"] * r["mbps"] * 1000, 96 * size * 8)
        assert r["legMs"] == (0 if name == "rtc" else 12)
    return [[r for r in data if r["variant"] == v] for v in ("own", "remote")]


def isolation(name):
    data = rows(name + "-isolation")
    assert [r["round"] for r in data] == [1, 2, 3, 4, 5]
    assert all(r["connections"] == 256 and r["delayMs"] == 300 for r in data)
    return median(r["p95Ms"] for r in data)


before, after = isolation("before"), isolation("after")
print(f"慢续租期间其余连接完成时间 P95 从 {before:.1f} ms 降到 {after:.1f} ms。")
print()
old, ref_old = trials("before", 8, 32768)
new, ref = trials("after", 8, 32768)
print("| 耗时（毫秒） | 改动前 | 同期 Remote | 改动后 | 同期 Remote |")
print("| --- | --- | --- | --- | --- |")
for label, metric in [
    ("连接可用", lambda r: r["firstMs"] - r["stages"]["responseMs"]),
    ("首个完整响应", lambda r: r["firstMs"]),
    ("空闲交互 P95", lambda r: sorted(r["idle"])[-2]),
    ("混载交互 P95", lambda r: sorted(r["mixed"])[-2]),
    ("读完 3 MiB", lambda r: r["ms"]),
]:
    cells = [f"{median(map(metric, group)):.1f}" for group in (old, ref_old, new, ref)]
    print("|", " | ".join([label, *cells]), "|")
print()
net = rows("net")
expected = {(n, mode, v) for n in range(3) for mode in ("weak", "break", "many", "jitter")
            for v in ("own", "remote", "free") if v != "free" or mode in ("many", "jitter")}
assert len(net) == len(expected) and {(r["n"], r["mode"], r["variant"]) for r in net} == expected
assert all(r["ok"] for r in net)
assert all(r["count"] == 16 for r in net if r["mode"] == "many")
assert all(r["drops"] > 0 for r in net if r["mode"] == "weak")
assert all(r["blocked"]["drops"] > 0 for r in net if r["mode"] == "break")
times = [r["afterRestoreMs"] for r in net if r["variant"] == "own" and r["mode"] == "break"]
print(f"模拟断网恢复后，原请求完成耗时中位数 {median(times):.1f} ms。")
rtc, _ = trials("rtc", 4, 16384)
print(f"本机原生 WebRTC 通道的 4 轮测试共校验 {sum(r['calls'] for r in rtc)} 次 OwnDsh 应答。")
