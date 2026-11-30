# persistence/

> L2 | 父级: ../CLAUDE.md

成员清单

RemoteDeviceStore.java: 设备目录与安装身份端口，支持离线回写和 Host 公钥原子 pin/重验。
JdbcRemoteDeviceStore.java: PostgreSQL keyset 分页，单查询比对 Host 安装和已 pin 公钥。断线回写 OFFLINE，保留设备开关和最后有效心跳。

RemoteAuditTrail.java: 将成功的 Remote 生命周期事件只追加到独立审计表，记录关联 ID，票据和密钥不入表。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
