# 远程连接对照测试

[网关并发隔离、弱网与原生 WebRTC 复测](../../../contracts/remote/benchmarks/2026-12-15/isolation/README.md)包含本轮原始数据、范围和复现命令。

最新控制协议的[配对复测与统计脚本](../../../contracts/remote/benchmarks/2026-12-15/pairing/README.md)单独保留基线和两批新样本。运行 `python3 contracts/remote/benchmarks/2026-12-15/pairing/summarize.py` 可校验并重算本轮结果。

在仓库根目录执行。只重算已有样本需要 Python 3 标准库，约一秒。脚本会核对整组轮号、传输量、有效调用次数、真实丢包、断网和两小时结果。任一项缺失即退出失败。

```sh
result=contracts/remote/benchmarks/2026-12-15
python3 plugin/scripts/remote-bench/summary.py "$result" | diff -u "$result/tables.md" -
python3 "$result/startup/summarize.py"
```

原始 `sources.sha256` 对应升级前的工作区。承载协议修订号 6 的数据和复测说明见[建连和交互延迟复测](../../../contracts/remote/benchmarks/2026-12-15/startup/README.md)。

## 重新测量

本次运行使用 macOS x64、Node 24.22.3、JDK 21、带 netem 的 Docker Linux x64、Python 3 和 OpenSSL。准备本仓库的依赖与构建产物，保留可选的原生 WebRTC 包。上游使用自己的 pnpm 版本和锁文件。

```sh
ref=$(mktemp -d)/ds-harness-remote
git clone https://github.com/liguobao/ds-harness-remote.git "$ref"
git -C "$ref" checkout --detach 5420cdce11feeef9a7a667c8b58e30b499e68fd2
(
  cd "$ref" &&
  corepack pnpm install --frozen-lockfile &&
  corepack pnpm --filter @ds-harness-remote/protocol run build &&
  corepack pnpm --filter @ds-harness-remote/crypto run build
)
(cd plugin && corepack pnpm install --frozen-lockfile && corepack pnpm run build)
(
  cd server &&
  ./mvnw -B -ntp -pl owndsh-modules/owndsh-enterprise -am -Dmaven.test.skip=false \
    -Dsurefire.failIfNoSpecifiedTests=false -Dtest=RemoteMeshTest test
)
sh plugin/scripts/remote-bench/run.sh "$ref"
```

[run.sh](run.sh) 把已验证的各阶段命令串起来，输出到新建的临时目录。新一轮至少需要两小时。不要把试跑、性能采样或失败后重试混入测量文件。对照前确认机器没有其他高负载任务。镜像标签可能更新，跨机器复测需记录内核和依赖差异。

- [网关](gateway.mjs) 使用测试数据库和过期后失效的临时测试身份。主机与控制端复用真实代码，测试替换业务响应。使用 `LEG_MS=12` 会给经过本机代理的每个 WebSocket 方向增加 12 ms，完整请求往返经过四段。未模拟 TCP 建连延迟、TLS 或带宽上限。
- [原生 WebRTC](rtc.mjs) 每轮检查两个原生子进程仍在运行。仅使用本机候选地址。两种实现使用相同的 [负载](workload.mjs)，直连块为 16 KiB，网关块为 32 KiB。
- [网络模拟](matrix.mjs) 需要同名的 Linux 内核模块和 qdisc 支持。仅通过 [docker.sh](docker.sh) 启动。容器无外部网络，只在容器的回环设备上设置流量规则。镜像提供 glibc，脚本挂载校验过的 Node 24 二进制。每次测量启动新进程，每组先做加密预热。
- [长连接](load.mjs) 使用单独的 Node 进程，各维持一对仅在回环地址通信的加密 WebSocket。每秒一次应答，十次中有一次是大响应。预期收到 7200 条并产生 120 个分钟采样点。
- [透明转发](../remote-relay-compare.mjs) 单独测量编解码和转发的开销。可在临时目录用 `node --cpu-prof /path/to/remote-relay-compare.mjs "$ref"` 另做采样。CPU profile 可能包含本机路径，归档仅保留函数名、文件名和命中数。

[本次实测和边界](../../../contracts/remote/benchmarks/2026-12-15/README.md)
