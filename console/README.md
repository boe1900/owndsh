# Product Console

开发、构建与测试使用 Node.js ≥24.15.0 和锁定的 pnpm；DSH Host/插件自身要求 Node.js ≥24.9.0。

```sh
pnpm install
pnpm check
pnpm dev
```

产品入口为 `/`，登录入口为 `/login`。本地开发将 `/enterprise` 与 `/healthz` 代理到 `CONSOLE_API_ORIGIN`，缺省为本机 OwnDsh TLS 入口 `https://127.0.0.1:62207`；自定义目标仍通过该环境变量覆盖；`/enterprise/auth/callback` 与部署 nginx 同构由本机 SPA 承接，PKCE 回调可在 dev 服务完成。`62209` 只承担 UI/HMR，完整 PKCE 通过服务端已注册回调的同源 Console 构建验收。

连接远端后端调试时，目标部署需设置 `ENT_CONSOLE_DEV_ORIGINS=http://127.0.0.1:62209`（服务端仅接受 loopback 主机 + 1024 以上显式端口的 origin，逗号分隔，生产留空）；随后 `CONSOLE_API_ORIGIN=http://<远端地址> pnpm dev` 即可完成登录、Cookie 会话与写操作，无需任何本机域名劫持。

侧栏“远程连接”列出本人设备、状态及不可连接原因。在线、开启远控且版本支持的设备以原生链接新标签打开 `/workspace.html?deviceId=...`，原管控台页面和 tabs 保留。设备目录支持手动刷新，刷新失败保留上次结果。账号菜单只保留账号动作，普通员工从 `/account` 同样看到自己的设备分组。早期 `/remote` 诊断页及导航已删除，远控统一从本人设备分组进入。

`pnpm dev` 和 `pnpm build` 自动构建共享协议包并生成原生 UI。`pnpm native:prepare` 可单独重建 `public/native-workspace/`。该目录不进入 Git。脚本使用 `native-runtime/` 独立锁定的官方 `@deepseek-ai/dsh@0.2.2-rc.3`，短暂启动隔离 Host 后采集静态资源，结束时清理进程和临时凭据。生成资源随 Console 发布，附带 `DSH_LICENSE`。Docker 构建执行相同步骤，运行容器只需要 Nginx。

开发时将 `CONSOLE_REMOTE_ORIGIN` 指向同一 Server 的 Remote HTTP 端口，默认 `http://127.0.0.1:8090`。浏览器仍使用 Console 同源 `/remote/ws/v1`，由 Vite 或部署 Nginx 转发 Upgrade。HTTP API 目标由 `CONSOLE_API_ORIGIN` 设置，两个目标必须属于同一套后端。
