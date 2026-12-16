# owndsh-plugin

OwnDsh 的 DeepSeek Harness 官方扩展点插件。它把 DSH Desktop 或 Harness Web 连接到自托管 OwnDsh Server，让员工使用企业身份、受管模型和受管插件，而不在本机保存供应商 API Key。

> 本包版本为 `0.2.2`，面向 Harness `0.3.0-rc.2`，Node.js 版本要求为 `^24.22.3 || >=26.13.1`。请先升级 OwnDsh Server 至 0.2.0，再升级插件。

## 安装

先让 pnpm 在 PATH 中可用：

```sh
corepack enable
corepack install --global pnpm@11.7.0
```

选择实际使用的 Harness profile：

```sh
# Harness Web
dsh plugin --profile web add --ignore-scripts owndsh-plugin@latest

# DSH Desktop
dsh plugin --profile desktop add --ignore-scripts owndsh-plugin@latest
```

从 Harness 源码运行 CLI 时：

```sh
pnpm --dir /path/to/deepseek-harness dsh \
  plugin --profile web add --ignore-scripts owndsh-plugin@latest
```

安装后重启对应 profile。填写管理员提供的 OwnDsh Server HTTP(S) 地址并完成企业登录。

## 登录保持

Harness 的 settings 服务保存 Server 地址。企业登录使用官方 authorization 流程，OwnDsh 负责浏览器 PKCE 回调和设备登记。设备激活并通过首次配置校验后，Host 才把续期凭据提交给官方 credentials 服务。取消登录不会写入新凭据。Access Token 只保留在 Host 内存中。正常重启会静默恢复登录。

主动退出、设备撤销、成员停用、改密或 30 天有效期结束后需要重新登录。

闲置时没有企业 SSE、定时配置请求或提前续期。请求遇到 Access Token 到期才续期，并合并并发续期；服务端认证 401 最多续期重试一次。Refresh Token 失效时显示登录门禁，网络故障保留凭据供下次请求重试。打开 OwnDsh 设置或点击刷新时更新目录；页面复用 Harness 已有通知读取本机状态，登录中仅作有截止时间的临时查询。

## 远程选择模型

远程页面通过被控设备上的插件读取 DSH 的 `models/catalog`。如果这里报 `ENT_REMOTE_DENIED`，请核对被控端插件与原生工作区的版本。更新插件并重启被控端后重新连接，无需撤销设备或清除会话。

如果模型切换成功，但续聊报 `MODEL_SWITCH_COMPACTION_FAILED` 且提示 `leaving no pressure budget`，请检查目标模型的真实上下文窗口、最大输出和压缩预留。DSH rc.2 默认额外预留 65,536 个 token。对于窗口为 65,536、最大输出为 4,096 的模型，可以在实际使用的 Agent 预设内，找到 `compaction` 组下的 `compaction-basic`，将下列策略合并到它的 `config` 中。

```yaml
modelPolicies:
  - provider: enterprise-openai-completions
    model: your-model-alias
    headroomTokens: 4096
```

将 `provider` 和 `model` 换成错误信息中的实际路由与模型别名。同一路由已有策略时直接修改该项。Web 预设有各自的压缩配置，修改顶层 `compaction-basic` 对这些预设无效。验证时在同一会话先得到一次回复，再切到目标模型继续发送。

## 更新与卸载

```sh
dsh plugin --profile web remove owndsh-plugin
dsh plugin --profile web add --ignore-scripts owndsh-plugin@latest
```

完全卸载只执行第一条命令。把 `web` 换成实际 profile。

## 官方模块

OwnDsh Desktop 新建配置时会启用官方连接器和插件市场。仍在使用 OwnDsh 插件的旧配置，首次迁移到新版 Desktop Host 时也会启用这两个模块。之后桌面端会保留用户的开关选择。

在 Harness Web 或社区桌面端，可从插件管理中按需启用以下模块。

| 要使用的页面 | 官方模块 |
| --- | --- |
| 插件 → 连接器 | `@deepseek-ai/dsh-client-ui-connectors` |
| 插件 → 发现 | `@deepseek-ai/dsh-experimental-plugin-market-bundle` |

企业登录、受管模型和技能可独立使用。模型目录通过官方接口逐项注册和替换，技能变更通过官方缓存刷新接口生效。

## 连接器

员工可在 dsh 的「插件 → 连接器」中安装 Linear、Notion、腾讯文档、飞书、企业微信、腾讯会议和钉钉，也可以通过「添加 MCP 服务器」或「导入 MCP 服务器」自行配置服务。dsh 负责保存配置和管理授权。

企业自研连接器按普通插件发布，员工从「插件 → 发现」安装。发布后不会自动出现在官方连接器列表中。插件通过 `mcpAccounts` 或 `cliAccounts` 注册账号并关联包名后，员工可在「插件 → 已安装」中打开插件详情，在「账号」中登录。

服务端升级到 V60 时会归档原企业连接器目录并清理相关管理权限。历史条目不会自动转为插件，员工在 dsh 中已添加的服务不受影响。

## 企业插件市场

管理员发布插件的 npm 包名、精确版本和展示元数据后，OwnDsh Server 会提供标准 dsh 插件索引。登录后，插件将本机回环地址加入官方市场，由 Host 使用当前企业会话获取索引。索引地址不携带企业令牌，退出时对应的本机路由失效。再次登录会生成新地址，避免复用上次登录的市场缓存。

首次启用官方市场时，如果当前配置还没有官方市场设置，插件会从旧版 OwnDsh 市场导入自定义来源。已有的官方设置优先，包括用户明确清空的列表。

员工在「插件 → 发现」中自行选择插件。官方 `pluginManager` 负责安装、启停、更新和卸载。各台设备独立选择，插件不向企业服务端上报设备插件库存。关闭市场不会影响连接器或企业登录。

企业插件可使用普通运行依赖、宿主 pnpm 和私有源认证配置。服务端提供包名、精确版本、安装 spec 和展示元数据。

项目与完整部署说明见 [github.com/boe1900/owndsh](https://github.com/boe1900/owndsh)。
