# deploy/

> L2 | 父级: ../CLAUDE.md

成员清单

README.md: Compose 快速部署索引、GHCR/阿里云 ACR 双仓库发布凭证与单机 Linux amd64 离线、amd64/arm64 在线运维真源，定义外部 TLS 与标准流日志采集边界、入口模型请求体放行要求、员工 profile、备份恢复、升级和仅应用回滚。
compose/: 四个常驻服务的部署拓扑、幂等 bootstrap 与 Server/Console 镜像；局部地图见 compose/CLAUDE.md。
nginx/: Console 静态资源与 API 的 HTTP 同源入口，并规范转发可选上级代理的协议/端口；局部地图见 nginx/CLAUDE.md。
scripts/: 发布包构建、安装、备份、恢复、升级和回滚事务；局部地图见 scripts/CLAUDE.md。
tests/: 不依赖生产 secret 的部署静态与容器配置门禁；局部地图见 tests/CLAUDE.md。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
