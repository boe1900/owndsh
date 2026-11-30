# remote/

> L2 | 父级: ../../../../../../../CLAUDE.md

成员清单

EnterpriseRemoteConfiguration.java: 装配 HTTP/Netty 共享 Gateway、Remote 审计与 listener，从身份配置派生可信来源和 Cookie 名。
application/: Remote 控制面编排、ticket 输入校验和 lease fencing。
domain/: Remote 设备摘要、ticket 状态和稳定错误码。
web/: 管理诊断、Harness 员工与 Console 浏览器本人设备 API；本人 ticket 携带已 pin 的 Host 公钥，浏览器不要求管理角色。
persistence/: Remote 设备快照的 PostgreSQL 读取端口与 adapter。
RemoteNettyProperties.java: Remote listener 地址、端口、TLS、frame 上限和 drain 配置，启动时校验。
RemoteNettyServerLifecycle.java: 内嵌 Netty carrier bind/close 生命周期，装配 Cookie 与 Origin，socket 线程解码，业务 executor 按 Channel 顺序执行认证和 Gateway 回调。
RemoteWebSocketHandler.java: 校验文本帧、协议 hash 与 JSON envelope，关闭异常 Channel，处理完入站批次后请求继续读取。
RemoteUpgradeAuthHandler.java: Cookie Upgrade 绑定部署 Cookie 名和可信 Origin，拒绝时返回 HTTP 401/403，通过后挂载身份重验。
RemoteProtocol.java: Java Remote v1 常量、ID/close code 与规范无填充 32 字节公钥校验，与 contracts/remote 同构。
RemoteRedisStateStore.java: Lua 原子签票、一次消费、租约续期和撤销 epoch 比较，批量读链路，票据与幂等结果分别过期。
RemoteGatewayAuthorizer.java: Gateway 的 Peer、lease、presence 写入确认、替换清理、撤销和链路审计端口。
RemoteGateway.java: 共享单 JVM Peer/Link，普通中继帧锁外重验、锁内提交，丢弃旧 Link 的在途授权结果。同设备替换隔离旧清理失败，新 Host 上报 presence 后接收控制请求。每 Channel 发送预算 4 MiB/256 帧，write future 回收，超限关闭故障 carrier，Close 至多一次并有 1 秒截止时间。
RemotePeerIdentity.java: Upgrade 后的租户、成员与终端身份值对象，不携带 Token。
RemotePeerAuthenticator.java: 平台 Token 到 RemotePeerIdentity 的认证端口。
RemoteControlGatewayAuthorizer.java: 将 Gateway 的实时授权、在线状态、Host 替换清理与审计交给 RemoteControlService。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
