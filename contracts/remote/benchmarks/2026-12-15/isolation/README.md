# 远程网关并发隔离与弱网复测

2026 年 12 月 15 日，macOS x64、JDK 21、Node 24.22.3，网络整形在隔离 Linux 容器内运行。改动前使用上一轮配对优化后的网关快照，前后两批使用同一个客户端、同一套基准代码和相同的对照版本。

## 结果

慢续租期间其余连接完成时间 P95 从 318.8 ms 降到 10.8 ms。

| 耗时（毫秒） | 改动前 | 同期 Remote | 改动后 | 同期 Remote |
| --- | --- | --- | --- | --- |
| 连接可用 | 271.0 | 225.2 | 265.6 | 226.9 |
| 首个完整响应 | 328.8 | 281.3 | 322.3 | 282.4 |
| 空闲交互 P95 | 61.7 | 57.9 | 61.2 | 58.0 |
| 混载交互 P95 | 96.8 | 96.4 | 95.3 | 90.7 |
| 读完 3 MiB | 956.4 | 3752.4 | 966.9 | 3750.9 |

模拟断网恢复后，原请求完成耗时中位数 1000.4 ms。
本机原生 WebRTC 通道的 4 轮测试共校验 580 次 OwnDsh 应答。

## 如何理解结果

- [并发基准](../../../../../plugin/scripts/remote-bench/BenchIsolation.java)对一条连接的续租校验增加 300 毫秒等待，另外 256 条已授权连接使用 16 个线程各转发并核对一个小帧。计时从提交第一项任务开始。每轮取第 244 个完成时间，预热一次后取五轮中位数。使用 Netty 内存通道和测试授权器，覆盖转发、锁竞争和任务排队，不包含网络、数据库吞吐和端到端加密成本。[改动前](before-isolation.jsonl)与[改动后](after-isolation.jsonl)显示这项等待减少约 97%。该数字只适用于这项阻塞实验。
- [真实 WebSocket 并发测试](../../../../../server/owndsh-modules/owndsh-enterprise/src/test/java/com/owndsh/enterprise/remote/RemoteGatewayConcurrencyTest.java)阻塞一条连接的续租，要求另一条连接在解除阻塞之前按顺序收到 64 个二进制帧并完成撤销。另一个用例让两个控制端同时申请同一主机，只有一方能成功。线程池和数据库连接池仍有共享容量限制。
- 网关对照沿用[配对阶段的测量条件](../pairing/README.md)。[改动前](before.jsonl)和[改动后](after.jsonl)各跑 8 轮，分别交替测量 OwnDsh 与 [Remote 0.6.11](https://github.com/liguobao/ds-harness-remote/tree/5420cdce11feeef9a7a667c8b58e30b499e68fd2)。强制中继，每段注入 12 毫秒延迟。每轮完整校验 145 次请求。交互 P95 为每轮 24 个样本的第 23 个，表中取各轮中位数。前后两批使用独立的 Java 进程和测试数据库。首响、混载延迟和批量读取耗时变化都在 2% 左右或以内，无法断言单连接性能显著改善。连接可用 220 毫秒、首响 280 毫秒、混载 P95 90 毫秒三个目标仍未达到。
- [Linux 网络整形](net.jsonl)在加密传输层运行，每个模式 3 轮。弱网为单向 150 毫秒、1 Mbit/s 和 5% 丢包，抖动为单向 40 毫秒加 12 毫秒抖动，另测 16 路并发和约 1.2 秒完全断流。恢复后核对原请求的唯一响应，再单独建立新会话。此项使用测试传输端点，未经过线上网关。网络测试与 Maven 回归并行运行，主要检查正确性。
- [原生 WebRTC](rtc.jsonl)使用本机候选地址和两个独立进程，每轮分别校验 145 次应答。真实加密链路的中继切换、控制连接替换和在途写入由插件测试覆盖。未重复双机公网、跨 NAT、长时间浸泡或生产负载测试。
- 本轮服务端远程模块 191 项、插件连接和恢复 33 项、架构与工作区 9 项通过。未更改控制协议指纹。

## 重算和复现

在仓库根目录运行以下命令。重测隔离场景需要先完成服务端远程模块 Maven 测试，以便获取实际测试类路径。其余场景的构建步骤见[基准说明](../../../../../plugin/scripts/remote-bench/README.md)。

```sh
python3 contracts/remote/benchmarks/2026-12-15/isolation/summarize.py
out=$(mktemp -d)
report=server/owndsh-modules/owndsh-enterprise/target/surefire-reports/TEST-com.owndsh.enterprise.remote.RemoteMeshTest.xml
cp=$(python3 -c 'import sys, xml.etree.ElementTree as e; print(e.parse(sys.argv[1]).find(".//property[@name=\x27java.class.path\x27]").get("value"))' "$report")
javac -proc:none -cp "$cp" -d "$out" plugin/scripts/remote-bench/BenchIsolation.java
java -cp "$out:$cp" com.owndsh.enterprise.remote.BenchIsolation
```

网关阶段设置 `LEG_MS=12 ROUNDS=8`，原生 RTC 阶段设置 `ROUNDS=4`，容器网络阶段设置 `START=0 MODES="weak break jitter many" ROUNDS=3`。历史网关使用当时的工作区编译快照，原始采样已归档。
