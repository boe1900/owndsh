"""Validate the complete trials before reporting any latency."""
import json
import math
from pathlib import Path
from statistics import median


def read(name):
    rows = [json.loads(line) for line in Path(__file__).with_name(name + ".jsonl").read_text().splitlines()]
    assert len(rows) == 16
    assert {(r["variant"], r["n"]) for r in rows} == {(v, i) for v in ("own", "remote") for i in range(8)}
    for r in rows:
        assert r["ok"] and r["calls"] == 145 and r["legMs"] == 12
        assert len(r["mixed"]) == len(r["idle"]) == 24
        assert math.isclose(r["mbps"] * r["ms"] * 1000, 96 * 32768 * 8)
        assert 0 < r["stages"]["responseMs"] < r["firstMs"]
        assert all(math.isfinite(v) and v > 0 for v in [r["firstMs"], r["ms"], *r["idle"], *r["mixed"]])
    return {v: sorted((r for r in rows if r["variant"] == v), key=lambda r: r["n"]) for v in ("own", "remote")}


def report(baseline, runs):
    metrics = [
        ("连接可用", lambda r: r["firstMs"] - r["stages"]["responseMs"]),
        ("首个完整响应", lambda r: r["firstMs"]),
        ("已连接后的首个请求", lambda r: r["stages"]["responseMs"]),
        ("空闲交互 P95", lambda r: sorted(r["idle"])[-2]),
        ("混载交互 P95", lambda r: sorted(r["mixed"])[-2]),
        ("读完 3 MiB", lambda r: r["ms"]),
    ]
    own = [r for run in runs for r in run["own"]]
    remote = [r for run in runs for r in run["remote"]]
    print(f"| 耗时（毫秒） | 改动前 {len(baseline['own'])} 轮 | 改动后 {len(own)} 轮 | Remote {len(remote)} 轮 | 自身变化 | 同轮快于 Remote |")
    print("| --- | --- | --- | --- | --- | --- |")
    for label, metric in metrics:
        groups = [[metric(r) for r in rows] for rows in (baseline["own"], own, remote)]
        cells = [f"{median(values):.1f} ({min(values):.1f}–{max(values):.1f})" for values in groups]
        change = median(groups[1]) / median(groups[0]) - 1
        wins = sum(a < b for a, b in zip(groups[1], groups[2]))
        print("|", " | ".join([label, *cells, f"{change:+.1%}", f"{wins}/{len(own)}"]), "|")


if __name__ == "__main__":
    report(read("before"), [read("after"), read("confirm")])
