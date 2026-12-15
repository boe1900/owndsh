# 单域名、多副本远程工作区

每个 Pod 启动同一份服务端镜像，包含业务 HTTP、Netty WebSocket 和可选的内部 gRPC 服务。默认单机模式保持不变。集群模式下，客户端继续访问同一个域名，无需指定实例或设置会话亲和。

## 部署前提

- 使用同一个 PostgreSQL、同一个逻辑 Redis 数据库和相同的企业配置。票据和租约依赖多键 Lua 脚本，使用单主 Redis 或保持单一键空间的高可用部署。当前脚本没有为 Redis Cluster 跨槽执行设计。
- 所有副本启用远程监听和集群模式，使用相同协议版本、租户、公开地址、JWT 签名配置、主密钥、ICE 配置和中继策略。外部流量只经过受信任的 HTTPS 入口，入口应覆盖来路转发头。保持原有 Console Nginx 对 `owndsh-server:8080` 和 `owndsh-server:8090/remote/ws/v1` 的转发。
- 各 Pod 能直接访问彼此的 Pod IP 和 TCP 8091。服务发现使用 Redis，Kubernetes Service 只发布 8080、8090。示例中的 NetworkPolicy 需要网络插件支持，允许同命名空间内的服务端 Pod 访问 8091。生产环境还应按入口标签收紧 8080 和 8090 的来源。检查其他叠加的 NetworkPolicy。
- 准备独立的内部 CA，只给本次部署的服务端副本签发证书。服务端通过该 CA 校验对端客户端证书，客户端还校验服务名 `owndsh-remote.internal`。叶证书需要同名 DNS SAN，支持 serverAuth 和 clientAuth。Secret 中放 PEM 证书链、未加密 PKCS#8 私钥和 CA 公钥证书。不要挂载 CA 私钥。证书在启动时读取，更新 Secret 后需滚动重启。更换 CA 时先部署包含新旧 CA 的信任链。
- 示例假设镜像采用 [服务端 Dockerfile](../compose/Dockerfile.server) 的用户 10001。用本次源码构建并在 Kustomize overlay 中把 `owndsh-server:cluster` 替换成实际镜像，推荐固定摘要。部署前备好 `owndsh-server-env` 和 `owndsh-peering` 两个 Secret，示例不包含账号或私钥。

## 环境配置

把 [Compose 服务端配置](../compose/compose.yml) 中业务所需变量写入受保护的 `owndsh-server-env`。包括 `ENT_PUBLIC_BASE_URL`、`ENT_POSTGRES_*`、`ENT_REDIS_*`、`ENT_MASTER_KEY`、`SA_TOKEN_JWT_SECRET_KEY` 和首次初始化管理员配置。数据库连接池按副本数累计，滚动升级还会临时多出一个副本。按数据库可用连接数设置 `ENT_POSTGRES_POOL_MAX_SIZE`。

| 变量 | 示例值 | 含义 |
| --- | --- | --- |
| ENT_REMOTE_ENABLED | true | 启动远程 WebSocket |
| ENT_REMOTE_CLUSTER_ENABLED | true | 启用多实例路由，默认 false |
| ENT_REMOTE_CLUSTER_ADDRESS | status.podIP | 内部绑定和通告地址，必须能从其他 Pod 直接访问 |
| ENT_REMOTE_CLUSTER_PORT | 8091 | 仅限内部 gRPC |
| ENT_REMOTE_CLUSTER_CA | /run/peering/ca.crt | 专用 CA 证书 |
| ENT_REMOTE_CLUSTER_CERTIFICATE | /run/peering/tls.crt | 叶证书及证书链 |
| ENT_REMOTE_CLUSTER_PRIVATE_KEY | /run/peering/tls.key | 叶证书私钥 |

渲染和检查清单可执行 `kubectl kustomize deploy/kubernetes`。在目标命名空间准备好 Secret 和镜像后应用 overlay，再用 `kubectl scale deployment owndsh-server --replicas=3` 扩容。保持至少两个就绪副本才能在某个 Pod 退出后继续受理新连接。首次从旧单机模式迁入时，旧版没有注册路由，应切换整组后重新连接设备，避免混合流量。回退也应整组切换。

## 连接生命周期

1. 主机认证后，归属 Pod 在 Redis 登记 `remote:owner:<deviceId>`，包含内部地址、端口和每次注册唯一的代次。有效期 90 秒，随主机在线状态刷新。新注册立即替换旧归属，无需等待超时。发布和清理时核对代次，防止旧连接延迟下线误删新记录。
2. 控制端连接任意实例。入口验证登录会话，再按目标设备查归属。同实例直接交给网关。跨实例为该连接建立一条有序双向 gRPC 流，首包包含已验证身份、设备公钥和连接请求，不转发登录 Cookie 或 Bearer。归属实例复核身份、代次和一次性票据，并负责租约、审计、加密帧顺序与失效检查。
3. WebRTC 协商仍走原协议，直连成功后业务流量不经过 Pod。中继时跨实例仅转发原有密文帧。每条流每方向的应用层等待队列最多 256 帧、4 MiB，超限关闭。没有 Redis 大流量广播或自动重放。查询连接和接管转到归属实例，并核验预期连接 ID。撤销先更新 Redis，再通知归属实例，通知失败仍有定期授权检查。
4. 示例要求新副本连续就绪 10 秒。旧 Pod 的 preStop 等待 5 秒，让入口有时间移除终止中的端点。镜像需包含 /bin/sleep。收到终止信号后，网关停止接入，通知两端并关闭控制连接。实际收敛时间取决于入口和网络。滚动升级仅适用于协议指纹一致的版本。
5. 活动会话的主机和控制端各建立控制与数据两条 WebSocket，入口应按四条连接预留容量。控制流中断后，双向就绪的 WebRTC 和健康的独立中继都能在有效租约内保留最多 10 秒，等待控制连接重新认证和租约轮换。承载中继的实例退出导致数据通道断开时，客户端重新换票和握手。见[恢复条件和限制](../../contracts/remote/README.md#网关故障与恢复)。本次协议指纹已变，首次升级要协调切换服务端、管控台和插件。

## 验收

在 server 目录执行以下命令。需要 JDK 21、Docker、PostgreSQL 17 和 Redis 8 测试镜像。测试容器由 Testcontainers 创建。

```sh
./mvnw -pl owndsh-modules/owndsh-enterprise -am -Dmaven.test.skip=false \
  -Dsurefire.failIfNoSpecifiedTests=false -Dtest='com.owndsh.enterprise.remote.*Test' test
```

集群上线前应在隔离命名空间验证跨节点 Pod IP 连通、两个入口分配到不同实例、扩缩容期间换票恢复、接管和撤销。压测分别记录 P2P 比例、每秒中继字节、建连 P95、PostgreSQL 连接数、Redis 延迟和工作线程负载。副本扩容不会消除共享存储或网络瓶颈。业务 API 的本地缓存、分布式 ID 和定时任务应结合部署环境单独验收。
