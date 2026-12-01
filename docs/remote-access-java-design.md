<!--
[INPUT]: docs/remote-access-implementation-design.md 的 Java Server 章节、OwnDsh 现有 Spring/Netty/Redis/PostgreSQL 边界。
[OUTPUT]: 提供 Remote Java Server 的模块、Netty 握手准入、Channel 发送预算与在途语义、状态处理和部署边界。
[POS]: OwnDsh Remote 的 Java Server 实施附录，被主实施文档引用；不拥有 Remote wire schema。
[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
-->

# OwnDsh Remote Java Server 实施设计

本文承载主实施文档的 Java Server 细节。Remote wire、HTTP、数据模型和验收顺序仍以 [remote-access-implementation-design.md](remote-access-implementation-design.md) 为准。

## 1. Java Server 详细设计

### 1.1 模块布局

P0 已落地的代码放在现有 `owndsh-enterprise` 模块，当前目录为：

```text
server/owndsh-modules/owndsh-enterprise/src/main/java/com/owndsh/enterprise/remote/
  application/                    # ticket 输入、资格判断、幂等签发、TURN credential、lease fencing
  domain/                         # 设备快照、ticket state、稳定 Remote 错误码
  persistence/                    # ent_device + ent_remote_device_config 查询 adapter
  web/                            # P0 管理 Controller 与脱敏响应 DTO
  RemoteProtocol.java             # wire version, limits, IDs and close codes
  RemoteNettyProperties.java      # listener/TLS/Origin/frame configuration
  RemoteNettyServerLifecycle.java # Netty bind, pipeline and graceful drain
  RemoteUpgradeAuthHandler.java  # Bearer and Origin upgrade boundary
  RemoteWebSocketHandler.java    # JSON envelope and hello.ack boundary
  RemoteRedisStateStore.java      # ticket/lease/epoch/presence Lua operations
  EnterpriseRemoteConfiguration.java

R1 至 R5 的 gateway、授权接缝、Host/Web carrier 和 transport adapter 已分别落在 Java 与 plugin 目录；真实 Redis/PostgreSQL 已通过 Testcontainers 验收，Java listener 也已通过真实 JDK WebSocket 的 `ws://` 与自签名 `wss://` loopback 网络级门禁，剩余工作是生产证书链、双节点、真实 Host 联调、跨 NAT 和 coturn 验收。这些目录不能复制第二套 frame DTO，也不能把业务 RPC 放进 handler。
```

Spring MVC 负责 REST。Netty 负责 Remote WebSocket 生命周期。Gateway 通过 `RemoteGatewayAuthorizer` 调用设备、在线状态与租约服务。

### 1.2 Netty pipeline

`RemoteNettyServerLifecycle` 当前装配如下。

```text
可选 TLS SslHandler
  → HttpServerCodec
  → HttpObjectAggregator（仅 Upgrade 请求，受限大小）
  → RemoteUpgradeAuthHandler（Bearer/Cookie、Origin）
  → IdleStateHandler（先观察入站 Pong，再交由协议层处理）
  → WebSocketServerProtocolHandler(/remote/ws/v1)
  → RemoteWebSocketHandler（文本大小、JSON envelope、协议字段）
  → RemoteGateway（授权、Link 状态、发送预算）
```

Cookie 握手须在升级前提交唯一且受信任的 `Origin`。默认信任 `ENT_PUBLIC_BASE_URL` 的 scheme、host 和 port，以及 `ENT_CONSOLE_DEV_ORIGINS` 中已校验的 loopback 调试来源。缺失、多值和 `null` 来源均被拒绝。显式配置 `ENT_REMOTE_ALLOWED_ORIGIN` 时，所有握手都必须精确匹配该值。默认配置下，Bearer 握手可省略 `Origin`。Cookie 名跟随 `ENT_PUBLIC_BASE_URL`，HTTP 使用 `enterprise-admin`，HTTPS 使用 `__Host-enterprise-admin`。来源不符返回 HTTP 403，Cookie 或 Bearer 会话无效返回 401，同一协议 hash 才能完成 hello 注册。

Socket EventLoop 负责收发和解码。每个 Channel 在业务 executor 上按序处理 Upgrade 鉴权、WebSocket 帧、Peer 巡检和租约截止时间。读取采用手动推进，业务 handler 处理完一批后才请求继续读取。

Gateway 的锁串行提交 Link 状态和发送。正常中继帧和定时巡检在锁外查询授权，回到锁内核对相同的 Link 和租约。撤租、断开或替换使在途授权结果失效。租约截止任务只检查本地截止时间。握手、控制帧和存储清理仍可在锁内访问存储。中继 payload 在入站校验时解码一次。

每个 Channel attribute 独立保存未完成写入的字节、帧数和发送准入状态。Gateway 按实际序列化 UTF-8 字节加 10 字节 WebSocket header 预留预算，上限为 4 MiB 和 256 帧，恰好上限可接纳。预算在 `writeAndFlush` 前预留，因此包含目标 eventloop 尚未执行的任务。Netty 维护出站顺序并允许暂时不可写的 Channel 继续排队。

每次 write promise 完成后回收对应预算，包括成功、失败和取消。生产 listener 在业务 executor 上执行完成监听器，以便在写入失败时处理 Link 清理。已提交的 frame 归 Netty，尚未提交的超限 frame 由 Gateway 释放。

写空闲 25 秒发送 Ping，连续 75 秒没有收到入站数据则关闭。读空闲、协议拒绝、消息超限和 Gateway 主动关闭共用同一入口，每个 Channel 最多发一次 Close。写完后关闭连接，socket EventLoop 在 1 秒后兜底关闭。超限或写失败先停用故障 Channel 的新发送，清理它的 Link 和租约，并给健康对端发送 `ENT_REMOTE_UNAVAILABLE`。租约释放或在线状态清理失败时记录日志，本地 Link 仍从索引中移除。

身份、公钥、lease 和序号仍在提交前裁决。已交给 Netty 的密文属于在途数据，撤权后不再接纳新帧，不承诺撤回已进入 TCP 的字节。普通 Link 关闭通知仍受预算限制，健康 Host carrier 可继续复用。租约广播在任何可能同步失败的写入前捕获两端，Link 被移除后停止剩余 ACK，也不重建 deadline。

`RemoteNettyServerLifecycleTest` 是 listener 的 loopback 网络级门禁。它用 JDK WebSocket 客户端完成真实 TCP、HTTP Upgrade、Bearer、Origin、`ws://`、自签名 `wss://` 和 `hello.ack` 验证。测试同时覆盖同一 JVM 内的客户端和通过 `ProcessBuilder` 启动的独立 JDK JVM 客户端，因此证明了本机进程边界上的连接行为。它仍不替代独立部署、生产证书链、浏览器、Host 插件或 WebRTC 验收。

发送回归由 `RemoteGatewayOutboundTest` 验证实际 UTF-8/帧数边界、future 与 ByteBuf 生命周期、撤权和同步失败重入；`RemoteGatewayEventLoopTest` 用两个真实 eventloop/latch 验证目标未执行时的预算，以及 executor 拒绝后的回收。当前每 Peer 只允许一个活动 Link。单连接 pending RPC 和新建 Link 速率不由此发送预算实现，后续如需调整，须独立确定端点责任和压测依据。

### 1.3 票据、在线状态与撤租

票据有效期为 10 秒，Redis 保留幂等记录 90 秒。同一幂等键只重放未消费的有效票据。已消费、已撤销或已过期的票据返回 HTTP 409 `ENT_REMOTE_TICKET_EXPIRED`，重新连接使用新的幂等键。

当前 Host Channel 关闭后，Redis 在线记录被删除，PostgreSQL 将就绪或刷新中的快照标为离线。设备远控开关和最后心跳保留，新的有效心跳恢复在线。

Host 心跳刷新在线时间，只有能力快照变化时才递增 `capability_revision`。租约检查在一次 PostgreSQL 查询中匹配目标快照和已固定的公钥。

已认证的同设备 Host 替换旧 Channel 时，Gateway 移除旧 Link，并清理 Redis 在线记录。设备列表沿用 PostgreSQL 的最近快照，直到新上报更新快照或旧快照过期。若清理失败，Gateway 记录日志并继续新连接的 `hello.ack`。新 Channel 持久化自己的 `presence.update` 后才接收控制请求。

管理撤租的 `If-Match` 匹配目标 Link 的撤销 epoch，新 Link 从 0 开始。Redis 原子比较并撤销，成功后关闭当前 JVM 中相同 ID 的 Link，再返回响应。签票、建链、断开、接管和撤租写入 `ent_remote_audit_event`，审计写入故障记录日志。

### 1.4 Server 状态与分布式部署

首版可以作为 Spring Boot 内嵌 Netty listener 运行，但必须把 Link 状态抽象为可迁移边界：

- PostgreSQL 保存设备、公钥、远控开关、审计和最终状态；
- Redis 保存 ticket、lease、presence TTL、连接路由和限流桶；
- Netty 节点保存活跃 Channel；Redis Pub/Sub 或 Streams 用于撤权广播；
- 同一 `linkId` 只允许一个 owner 节点处理；撤权事件必须幂等；
- 未来拆独立 Remote Gateway 时，REST 契约和 `RemoteGateway` 接口不变。

若部署多节点，入口负载均衡必须支持 WebSocket Upgrade 和稳定路由；不能只把 Channel 放本机内存后宣称支持水平扩展。

### 1.4 Server 处理顺序

```text
1. Upgrade：Origin / host / path / header 校验
2. hello：解析与 Upgrade 身份绑定的 role、protocol、capability
3. 设备与会话授权：tenant/user/device/status/key
4. PeerRegistry：替换同 device 的旧连接
5. connect.request：检查 ticket、目标、能力交集、link 状态
6. connect.incoming：发给 Host；Host 明确 accept/reject
7. signal：只按 linkId 和方向转发
8. transport.selected：校验 capability 和状态转换
9. secure.handshake：只转发 opaque handshake，校验 step/counter
10. relay：计数器、大小、速率、队列、lease 检查后转发
11. close：记录元数据、删除本 link 索引、保留新连接
```

### 1.5 Java 不实现的部分

不在 Java 中实现 `ice4j`、Java 原生 WebRTC、Jitsi Videobridge、业务 Noise 解密、文件系统、PTY、Harness Session。引入这些组件只会扩大 native、媒体和生命周期复杂度，当前目标不需要。
