# application/

> L2 | 父级: ../CLAUDE.md

成员清单

RemoteTicketRequest.java: 控制端请求 ticket 的外部输入校验，绑定 controller identity、能力和版本。
RemoteControlService.java: 编排本人设备资格、票据重放、Peer/lease 授权和审计。Host 替换清理 Redis presence，当前 Host 断开时同时回写 PostgreSQL 离线状态。管理撤租在 Redis 原子比较 epoch，Console 会话有效性由 Gateway 重验。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
