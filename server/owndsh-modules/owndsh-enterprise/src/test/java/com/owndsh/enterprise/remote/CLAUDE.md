# remote/

> L2 | 父级: ../../../../../CLAUDE.md

成员清单

RemoteDeviceSnapshotTest.java: 验证设备状态、远控开关和 presence TTL 的连接资格不变量。
RemoteTicketRequestTest.java: 验证控制端 ID、公钥和 capability 输入边界。
RemoteTicketStateTest.java: 验证升级前十字段 Redis JSON 默认 Harness 来源，以及 Console 状态拒绝伪造 installation。
RemoteWebSocketHandlerTest.java: 验证 hello 的协议版本与帧边界、Cookie 名和 Origin、401/403 及拒绝后的请求回收。
RemoteGatewayTest.java: 验证已认证密钥覆盖、角色/握手步骤、双端 lease ACK、空闲到期、续租、逐帧双端各一次授权、转发校验期间撤销、暂时不可写时有序转发与仅关闭 Link。
RemoteGatewayDisconnectTest.java: 验证 CAS 接管、并发断开、旧 Host 清理异常隔离以及锁外授权等待期间撤租、丢弃迟到中继帧。
RemoteGatewayFixture.java: 协议帧、认证 Pair、可推进时钟及授权存储故障注入，发送经过实际 Gateway。
RemotePendingWrites.java: 慢消费者测试 handler，持有 frame/promise 并控制完成、失败和关闭回收，明确测试端 ByteBuf 所有权。
RemoteGatewayOutboundTest.java: 验证 UTF-8 字节和帧数预算、成功/失败回收、旧 Channel 隔离、同步 ACK 失败重入、积压时撤权与单次 Close 截止时间。
RemoteGatewayEventLoopTest.java: 通过两个真实 Netty eventloop 和 latch 验证未执行写任务计入预算，任务/关闭 deadline 拒绝后仍释放消息并隔离故障 carrier。
RemoteNettyServerLifecycleTest.java: 通过 JDK WebSocket 客户端验证 TCP/HTTP Upgrade、Bearer、同源 Cookie、hello.ack 及业务 executor 有序接收。
RemoteWebSocketProbeMain.java: 独立 JVM 的最小 WebSocket 客户端，验证 `ws://`/`wss://` hello.ack 进程边界，不属于生产 client。
RemoteControlServiceIntegrationTest.java: 真实 PostgreSQL/Redis 验证 Host 替换保留设备快照及清除签票资格、在线与离线、本人设备授权、跨登录拒绝、并发公钥 pin、票据重试、撤租版本与审计。
RemoteEmployeeApiTest.java: MockMvc 验证员工 Bearer/安装准入、owner cursor 隔离、设备列表无密钥及新旧 ticket JSON 形状。
RemoteConsoleApiTest.java: MockMvc 使用真实同源上下文解析器验证本人连接操作/输入边界、owner/404/409、本人分页、跨登录/账号 cursor 拒绝、Host pin、外站写和 Harness/退出拒绝。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
