# persistence/

> L2 | 父级: ../CLAUDE.md

成员清单

RemoteDeviceStore.java: 设备目录与安装身份端口，提供绑定已 pin 公钥的设备快照。
JdbcRemoteDeviceStore.java: PostgreSQL keyset 分页、Host 公钥原子 pin 和目标快照重验。能力版本随快照变化，心跳独立刷新在线时间。

RemoteAuditTrail.java: 将成功的 Remote 生命周期事件只追加到独立审计表，记录关联 ID，票据和密钥不入表。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
