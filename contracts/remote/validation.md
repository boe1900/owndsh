# 远程工作区验证记录

[网关并发隔离、弱网与原生 WebRTC 复测](benchmarks/2026-12-15/isolation/README.md)包含本轮原始数据、范围和复现命令。

本轮[独立中继配对复测](benchmarks/2026-12-15/pairing/README.md)覆盖新控制协议。服务端 189 项、核心库 41 项、契约 5 项、插件 119 项、浏览器 77 项和架构检查 9 项通过。另已通过插件构建与类型检查。下文的双机记录来自此前版本，本轮未用新版指纹重复双机或公网验证。

2026 年 12 月 15 日，单网关、两个本机 Netty 实例、独立 Redis 和 PostgreSQL、实例间双向 TLS gRPC。测试使用一次性合成设备与临时登录身份，无生产账号。两台真实设备分别运行插件的主机和控制端链路，业务处理器返回可校验的测试内容。

## 双机强制中继

主机运行在 Linux ARM64 NAS，控制端运行在 macOS x64。主机通过回环地址上的 SSH 端口转发访问隔离的测试网关。管理网络使用 Tailscale，探测显示东京 DERP 中继。两条 WebSocket 在此测试里共享 SSH 底层连接。公网域名在两端都通过 HTTPS 证书校验并返回 HTTP 200，双机传输没有经过这个域名。

下表是调优后单次完整运行，不能据此推算线上分位数。计时来自控制端的单调时钟。

| 观测项 | 实测 |
| --- | --- |
| 取得测试票据后到首个 128 字节响应校验完成 | 6.48 秒 |
| 1 MiB 下载，逐字节校验 | 86.37 秒，约 11.9 KiB/s |
| 同时串行发送 12 次小读取 | 中位数 1.45 秒，最大 2.28 秒 |
| 主机开始处理 POST 后，切断主机控制连接到原响应到达 | 0.94 秒，主机只执行一次 |
| 从触发断开到下一次读取成功 | 1.42 秒 |
| 从触发断开到双方确认控制恢复 | 4.76 秒，含主机测试程序延迟 1.7 秒再拨号 |
| 恢复后的检查 | 新租约续租成功，读取成功，管理员接管使双方停止。主机累计执行 17 次请求 |
| 两个 Node 进程各自的峰值 RSS | 控制端约 118 MiB，主机约 106 MiB，未计入网关与数据库 |

调优期间出现过授权检查超时、心跳超时和控制流丢失。最终运行使用连接池，授权结果过期可重新检查一次，主机按周期发布在线状态。普通读请求缓慢时，后续文件使用较小的发送窗口。早期失败运行中，一个小请求曾耗时约 15 秒。测试环境和链路有波动，不能将时间差单独归功于某个改动。

## 可重复验证

- 服务端运行远程模块的 Maven 测试，包含 [数据通道校验](../../server/owndsh-modules/owndsh-enterprise/src/test/java/com/owndsh/enterprise/remote/RemoteRelayChannelsTest.java)、[跨实例接入与断线](../../server/owndsh-modules/owndsh-enterprise/src/test/java/com/owndsh/enterprise/remote/RemoteMeshTest.java) 和 [Redis 租约轮换](../../server/owndsh-modules/owndsh-enterprise/src/test/java/com/owndsh/enterprise/remote/RemoteControlServiceIntegrationTest.java)。受控时钟下，250 毫秒内双向中继共享一次有效授权，过期后重新校验。慢查询连续超时、明确撤销、过期和重复序号均停止转发。
- [客户端链路测试](../../plugin/packages/bundle/tests/remote-secure-link.spec.ts) 覆盖在途写入、通道丢失及恢复。另用真实本机 WebRTC 和两个网关停止主机侧监听器，确认直连保留、后续续租和接管成功。原生后端与 werift 两个方向的互通在 macOS x64 验证。
- 构建 contracts 与 remote-core 后，在仓库根目录运行 `REMOTE_QUEUE_BENCH=1 node plugin/scripts/remote-link-bench.mjs`。模拟往返 40 毫秒和大块发送开销，8 路各 256 KiB 并发时，5 轮小请求耗时介于 73 和 80 毫秒之间。此项没有经过真实网关。
- 公网验收仍需将两个客户端接入与新指纹匹配的隔离 WSS 入口，分开测试强制中继及实际选中的 ICE 路径。保留相同设备、网络、负载与故障时间点，和参考项目交替运行。双机测试没有验证公网直连成功率、真实 Kubernetes 滚动升级或同条件公网速度差。[本机受控对比](benchmarks/2026-12-15/README.md) 单独记录双方的性能和两小时加密长连接测试。
