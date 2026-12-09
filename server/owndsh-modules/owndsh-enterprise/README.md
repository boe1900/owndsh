# owndsh-enterprise

企业治理后端领域模块。T03 提供 PostgreSQL Flyway `V1` 至 `V5`、用途隔离 AES-256-GCM、
bootstrap revision CAS 和只追加审计事务基础设施；T04 在同一模块内增加 OIDC、LDAP、LOCAL
身份适配器、稳定 external identity、显式组映射和身份管理 API；T05 增加固定 public client 的
Authorization Code + PKCE、Sa-Token 终端隔离、公开登录页与设备生命周期；V28 增加绑定 installation 的
30 天单次轮换 Refresh Session；T08 增加
provider/model/grant 管理、provider 密钥保护、有效默认解析和 runtime bootstrap 模型目录；T09
增加 Flyway `V6`、叠加配额、PostgreSQL reservation、Redis lease、结算恢复和用量 API；T10
增加请求级授权、三协议透明 upstream、原生 SSE、计费终态和模型调用审计；T13 增加
Flyway `V34`、插件安装配置登记、发布/可见范围、安装前授权；T16
增加 Flyway `V9`、官方 Session format v0 精确 JSONL/hash、AES-GCM 远端副本、读取权限、tombstone 与 retention。T19 补齐显式审计白名单与查询/retention；T20 在模块前置增加 2 MiB 普通 JSON 上限、稳定 413 和未知故障秘密隔离。

## 身份边界

- OIDC 使用 Nimbus 完成 Discovery、Authorization Code + PKCE、声明算法/JWKS、issuer、
  audience 和 nonce 校验；原始 Token 与未映射 claims 不离开 adapter。
- LDAP 使用 manager search + user bind；页面以 `ldap://` 和 `ldaps://` 区分明文与 TLS，旧 API 仍支持 StartTLS，过滤值按 RFC 4515
  转义，并要求显式稳定属性（如 entryUUID），不回退到可变用户名。
- LOCAL 复用 Host BCrypt、Redis 失败计数和锁定策略，以 userId 为稳定 subject。
- 外部身份只按 source + issuer + subject 解析；不会按 username/email 自动合并，也不会自动
  分配角色。多组映射到不同部门时不覆盖已有部门。

管理端点位于 `/enterprise/admin/v1/identity-sources` 和
`/enterprise/admin/v1/group-mappings`，使用 `ent:identity:read/write`、统一
`data/requestId` envelope、revision CAS 和最大 200 条的 keyset cursor 分页。cursor 使用
master key 的独立 `API_CURSOR` 用途进行 AES-GCM 认证，并绑定 tenant 与筛选条件。响应只暴露
`secretConfigured`，不返回秘密或密文。

部署必须通过 `ENT_MASTER_KEY` 注入精确 32 字节值。开发期只有显式设置
`enterprise.auth.allow-insecure-oidc=true` 才允许 HTTP OIDC；生产保持默认 false。LDAP 在身份源页面只填写 URL：目录只提供明文时填写 `ldap://...`，TLS 目录填写 `ldaps://...`；旧 API 仍兼容 `ldap://` + StartTLS。

## 平台登录与设备边界

- `dsh-desktop` 只接受 `http://127.0.0.1:<1024-65535>/callback` 和 UUID v4 installation；
  `enterprise-admin` 只接受配置的精确 HTTP(S) redirect，两个 client 的参数和 Token 不能混用。
- Redis 登录事务 TTL 为 5 分钟，授权码 TTL 为 60 秒；code 使用 Redis `GETDEL` 先消费再校验，
  redirect/client/installation/verifier 任一不匹配都不能恢复或重放。
- Sa-Token 会话绝对有效期 12 小时且 `is-share=false`。Harness terminal 使用
  `deviceType=harness, deviceId=installationId`，管理端使用独立 `console` terminal。
- `dsh-desktop` 登录签发绝对有效 30 天的 opaque Refresh Token，PostgreSQL 只保存 SHA-256 摘要；
  每次刷新原子轮换且不延长 family 到期时间，旧 Token 重放会吊销整个 family 和该 installation 的 Access Session。
- Runtime 设备授权只读取服务端 Sa-Token terminal，不信任 `X-Device-Id`。撤销设备更新数据库和
  审计同一事务，随后幂等吊销该 installation 的 Access/Refresh Session；其他设备保持有效。

认证入口为 `/enterprise/auth/v1`，设备 Runtime 入口为 `/enterprise/api/v1/devices`，管理入口为
`/enterprise/admin/v1/devices`。设备管理读取与撤销分别要求 `ent:device:read/revoke`。

## 受管模型与 bootstrap 边界

- provider 创建时 credential 必填，只以 `PROVIDER_SECRET` 用途的 AES-256-GCM 密文保存；读取接口
  仅返回 `credentialConfigured`。更新必须显式给出 `replaceSecret`，未替换时保持原密文。
- provider test 使用草稿 base URL、timeout 和可选新 credential 请求 `/models`，不跟随重定向；
  响应正文以 4 MiB 为上限且只投影 OpenAI `data[].id`，连同成功、延迟和稳定状态类别返回。
- 模型、provider、grant 都为 `ACTIVE` 才能进入员工目录。USER 与当前 DEPT 授权取并集，默认优先级
  为 USER、DEPT、`sortOrder` fallback，客户端看不到 provider route 或上游模型名。
- Host `sys_user/sys_dept` 使用固定部署的全局主键；tenant 约束施加在 `ent_model_*` 企业事实链上。
  本模块不声称支持详细设计明确排除的 SaaS 多租户。
- `/enterprise/api/v1/bootstrap` 每次重新验证 `dsh-desktop` Token 对应的 ACTIVE 设备与当前用户，
  当前填充有效模型、全部适用配额和 USER>DEPT>ALL 插件期望；Session 同步策略仍由 T17 客户端独立实现。

模型管理入口为 `/enterprise/admin/v1/providers`、`/enterprise/admin/v1/models` 和
`/enterprise/admin/v1/model-grants`，分别使用冻结的 `ent:model:*` 与 `ent:grant:*` 权限码。
创建请求要求 UUID v4 `Idempotency-Key`，更新和状态动作要求 revision `If-Match`；模型与授权删除
达到目标状态后可安全重放。

## 配额与用量边界

- 生效策略是所有 ACTIVE DEFAULT、当前 DEPT 和 USER 策略的并集，不做覆盖合并；所有上限独立
  叠加，并在应用层强制按 policy ID 排序。
- 自然日/月以 `ENT_DEPLOYMENT_TIME_ZONE` 计算。首次启动把 IANA Zone ID 写入
  `ent_quota_runtime_config`，后续配置漂移会拒绝启动，不能通过重启改变累计边界。
- Token 预留在 PostgreSQL 短事务内锁定全部窗口并写 reservation；所有预留、结算、释放和恢复
  统一按 policy/type 加锁。50 并发由数据库约束和行锁防超卖，不依赖 JVM 本地锁。
- Token 采用预留准入、实测结算：通过预留检查的请求允许完成，实际消耗即使超过窗口额度也全额记账，
  后续请求在准入时被拒绝。已获准的并发请求仍可完成，因此超额可能来自多笔在途请求；
  供应商额外输入不一定在本地预估内，此规则不承诺固定的超额比例或金额上限。
- RPM 与并发使用单个 Redis Lua 对全部适用策略全成全败；并发 lease 为 120 秒，可续租、显式
  释放并由 TTL 回收。Redis 获取失败会释放数据库预留。
- reservation 固化 requestId 与窗口快照，状态只允许 RESERVED、SENT、RELEASED、SETTLED、
  CHARGED_MAX。过期 RESERVED 释放；过期 SENT 优先按已保存 usage 结算，缺失时按预留上限扣额，
  恢复使用 `SKIP LOCKED`。V29 将实测 `totalTokens` 与配额扣额 `chargedTokens` 分开；
  CHARGED_MAX 不进入实测总计，页面标记用量未知，历史估算扣额保留但不再伪装成输出 Token。
- 管理配额与 ledger 分别位于 `/enterprise/admin/v1/quotas`、`/enterprise/admin/v1/usage`；ACTIVE
  `dsh-desktop` owner 通过 `/enterprise/api/v1/usage/me` 查询本人实时计数。ledger 不包含 prompt、
  messages、provider route 或 credential。

## 模型网关边界

- `/enterprise/gateway/v1/chat/completions`、`/responses`、`/messages` 分别承接 Harness 官方
  Completions、Responses 与 Anthropic Messages 请求，只统一要求 UUID v4 幂等键、`stream=true` 和
  受管 alias/`enterprise/default`，并校验输出字段格式；其余原生协议字段透明保留并交给官方客户端与上游定义。
- Completions 接受 `max_tokens` 或 `max_completion_tokens`，Responses 接受 `max_output_tokens`，
  Messages 接受 `max_tokens`；非空上限字段必须为正整数且不能混用，服务端不与模型 profile
  的 `maxTokens` 比较，也不为省略字段补写默认值。客户端明确给出的值原样写入上游并用于额度预留；
  省略或 `null` 时上游保持省略，额度只按可见输入估算；Completions 未提供
  `max_completion_tokens` 时仍支持 `max_tokens`。
- 每个请求重新验证 ACTIVE `dsh-desktop` 设备、当前 ACTIVE 用户、grant、model 和 provider；客户端
  bootstrap 快照不是授权事实，上游模型名、base URL、协议和 credential 只来自服务端配置。
- 网络期间不持有数据库事务。发送前在同一短事务提交 SENT 与 accepted 审计；明确 4xx 拒绝
  （不含 408）释放，响应丢失或发送结果不明时保留未知用量扣额。等待响应头和转发期间每 30 秒续租，
  续租失败中止上游，首包写入失败及所有退出路径都关闭连接。
- 等待上游事件时每 5 秒发送 SSE 注释心跳，心跳与正文由同一线程写出，不影响独立续租。
  网关使用 Servlet 可刷出的响应流，避免 Spring 通用响应流默认屏蔽 `flush()` 导致正文和心跳缓冲。
  HTTP 异步错误、超时或下游写失败时先关闭上游并停续租，再按已有 usage 幂等结算和释放并发名额；
  用量观察与结算串行，取消不会覆盖已经确认的实测量。心跳探测依赖网络错误可见性，不保证供应商停止计费。
- 最终 usage 在转发该事件前写入独立事务快照。断流、超时或取消仍保留已确认用量；终态与 finished
  审计共同提交，失败可重试或由恢复任务按快照结算。Redis lease 清理失败由 TTL 回收，不回滚账本。
- JDK HttpClient 按 provider 协议固定请求 `/chat/completions`、`/responses` 或 `/messages`，选择 Bearer
  或 `x-api-key` 认证并禁止重定向。Server 只观察各协议 usage 和原生终态用于可信结算，不改写消息、
  tools、reasoning 或 replay；正常 SSE 透明转发，错误转换为脱敏的原协议错误事件，确保官方客户端
  报告失败；Responses/Anthropic 不要求虚构 `[DONE]`。缓存别名择一计数，独立缓存读写分别纳入总量。
- Harness 的消息、tool、reasoning effort、Responses replay、取消和错误语义由官方
  `@deepseek-ai/dsh-llm-pi-ai` 负责，企业后端不得复制同一协议层。
- provider credential 仅在建连局部解密并清零临时 byte/char 容器；请求正文、原始上游错误、URL、
  Authorization、reasoning 和 tool 内容都不能进入异常、日志、审计或 ledger。

## 插件服务端边界

管理员通过 JSON 登记包名、精确版本、安装目标及名称/简介/作者/分类/源码仓库。相同包名/版本/配置幂等，修改配置需新版本；同包事务串行，发布/退休和范围替换保留 CAS 与审计。

支持 npm 精确版本、固定 commit 的 GitHub 包和 HTTP(S) tgz。服务端不接收、下载或签名插件包。普通 dependencies、peer 和脚本由宿主 pnpm 自己处理，私有源认证留在客户端宿主。

管理入口 `/enterprise/admin/v1/plugins` 使用 `ent:plugin:read/write`。runtime 的 `/plugins/assignments` 每次重新确认 ACTIVE 用户和设备及有效范围，客户端显式安装前重新读取。Bootstrap 与目录共用安装配置投影。

设备插件库存及其运行异常展示已退役。管理库存查询与 runtime 库存上报路由已删除，V58 删除 `ent_device_plugin`，保留插件登记、发布、范围与每次安装前授权。`PLUGIN_INVENTORY_REPORTED` 仅供历史审计读取，不再生产新事件。

V34 清空旧上传目录、可见范围和库存并删除制品列，保留历史审计。更新后需重新登记插件，同步更新 Server/Console/员工插件，不提供旧上传协议兼容。

## Session 服务端边界

- runtime batch 的 `payloadBase64` 解码为精确 UTF-8 JSONL；payload SHA-256 包含换行，rolling hash 只拼接
  raw event line，不重序列化 JSON。官方 rc.7 `SESSION_FORMAT_VERSION=0`，其他版本稳定拒绝。
- 首批从 seq 0 建立 owner/source device 绑定；后续在 replica 行锁内判定连续、完整幂等、gap、diverge 和
  跨设备冲突。数据库唯一键兜底并发幂等，不使用 JVM 本地锁表达复制事实。
- header、title 和每条 raw event line 分别用 `SESSION_CONTENT` AES-256-GCM 加密，AAD 绑定 tenant、表、
  replica/event ID、字段和 key version；event 表只额外保存 type/time 与 rolling-hash checkpoint。
- 员工只列出、导出和删除本人副本。管理 metadata 列表不解密正文；content 入口独立要求
  `ent:session:content:read` 且每次写审计，不能由 `ent:session:read` 隐式获得。
- 删除清空 header/title/event 密文并保留 `DELETED` tombstone；每日 retention 把 90 天未更新正文变为
  `EXPIRED`，两者都阻止后台重传。restore-record 只记录 Host 已完成的关联审计，本地新副本属于 T17。

runtime 入口位于 `/enterprise/api/v1/sessions`，管理入口位于 `/enterprise/admin/v1/sessions`。默认单批
上限 1 MiB、保留 90 天、每批清理 100 条，分别由 `enterprise.session.*` 配置覆盖。

## 安全与故障边界

- 普通 enterprise JSON 在 MVC 解序列化前有界读取，chunked 同样受 2 MiB 限制。三条模型 POST 跳过通用请求体预读，由网关先验证设备会话，再按默认 32 MiB 限量读取（`ENT_MODEL_REQUEST_MAX_BYTES` 可覆盖）。超限返回 `413 ENT_REQUEST_TOO_LARGE`。插件 multipart 保留 50 MiB 制品精确计数。
- 数据库、Redis 或磁盘的未知运行时故障返回 retryable `ENT_PLATFORM_UNAVAILABLE`；服务端日志只写 requestId 和异常类型，不写可能含凭据的 message 或 stack。
- PostgreSQL、Redis 与 master key 的隔离备份恢复由仓库 T20 演练脚本验证；生产入口、TLS 与可信代理由 T21 部署交付承担。

## 数据库

本模块只支持 PostgreSQL。Flyway migration 位于 `src/main/resources/db/migration`，假定 Host
PostgreSQL 基线已经存在，并为企业表创建显式外键、检查约束和索引。`V4` 向 `sys_role` 增加
真实的 `built_in` 列并写入固定角色和权限集合；`V5` 为默认 tenant `000000` 写入 LOCAL 身份源、
默认配额策略和 `BOOTSTRAP` revision；`V6` 冻结部署时区并给 reservation 增加可恢复 requestId；
`V8` 把历史 assignment 期望态前向迁移为 `INSTALLED/ABSENT` 并冻结客户端调和库存状态；`V9` 不修改
已发布 V3，而是前向把尚未启用的 Session `format_version > 0` 历史约束修正为官方 rc.7 的精确 v0；
`V28` 建立只存摘要、绑定用户/client/installation、保留轮换重放证据的 Refresh Session family。

## 测试

测试需要可用的 Docker daemon，并使用本机或自动拉取的 `postgres:17-alpine`、
`redis:8-alpine` 和 `osixia/openldap:1.5.0` 镜像：

```sh
JAVA_HOME=/usr/local/opt/openjdk@21 \
PATH=/usr/local/opt/openjdk@21/bin:$PATH \
./mvnw -B -ntp -pl owndsh-modules/owndsh-enterprise -am \
  -Dmaven.test.skip=false test
```

测试从真实 Host PostgreSQL 基线启动数据库，分别验证一次性迁移和逐版本升级；不会使用 H2
模拟 PostgreSQL 约束。身份/设备/网关测试还会启动 WireMock OIDC/DeepSeek、OpenLDAP StartTLS、
Redis 8 和 PostgreSQL 17 Testcontainers，并使用 OpenAPI 派生 JSON Schema 验证认证、设备、模型、
配额、bootstrap、用量、模型流、插件与 Session 接口的成功/失败响应。插件测试还覆盖安装目标、
并发幂等登记、assignment 优先级、自选安装范围、越权/退休版本拒绝、库存路由退役、目录保留和旧目录清理迁移；Session
测试覆盖精确字节 hash、连续/重复/gap/diverge/跨设备/并发、密文、正文权限、删除与 retention。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
