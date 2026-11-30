# web/

> L2 | 父级: ../CLAUDE.md

成员清单

RemoteController.java: 管理诊断与本人票据签发，撤租用 Redis epoch 比较并关闭准确本地 Link。
EmployeeRemoteController.java: 员工 Bearer 的本人其他设备列表与安全 ticket，cursor 同时绑定用户和源 installation。
ConsoleRemoteController.java: 用同源写校验后的 Console Cookie 会话提供本人设备分页、新票、连接查询与 expectedLinkId CAS 接管。
RemoteDeviceView.java: 设备列表与 capability 的脱敏响应投影。
RemoteLeaseView.java: lease 撤权结果投影，不暴露 Redis epoch 和 owner。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
