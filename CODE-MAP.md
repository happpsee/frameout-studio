# FRAMEOUT 代码地图

[打开 DeepWiki 中文导览](https://deepwiki.com/search/7fa6f61b-6f7b-41a3-b163-650515a04f11) · [浏览 DeepWiki](https://deepwiki.com/happpsee/frameout-studio) · [前端目录](apps/web/src/README.md) · [自托管配置](deploy/README.md)

DeepWiki 的索引可能晚于代码更新。下面的链接都指向正在浏览的分支或提交。第一次读项目，建议从 [Studio](apps/web/src/core/Studio.tsx) 打开一个镜头，沿着它的卡片 ID 追到成片。

```mermaid
flowchart LR
    Lobby["项目大厅"] --> Studio["React 工作台"]
    Studio --> Canvas["画布与分镜"]
    Canvas --> Film["时间线与本机导出"]
    Studio --> Storage{"项目保存位置"}
    Storage --> Browser["本机浏览器"]
    Storage --> Electron["桌面数据目录"]
    Storage -->|登录并启用服务端存储| Files["服务器项目目录"]
    Studio -->|生成与查询| App["Express 服务"]
    App --> Engine["任务引擎"]
    Engine --> Providers["模型供应商或网关"]
    App -->|转发| Providers
    App -->|账号与团队| API["FastAPI"]
    API --> Database["SQLite 或 PostgreSQL"]
    DesktopAgent["本机 Agent"] -->|桌面通道| Studio
    RemoteAgent["远程 MCP"] --> App
```

## 从操作找到源码

| 操作 | 入口 | 接下来读什么 |
| --- | --- | --- |
| 搜索并打开项目 | [ProjectSearch](apps/web/src/shell/lobby/ProjectSearch.tsx) | [大厅的筛选范围](apps/web/src/shell/lobby/Lobby.tsx) → [项目路由与预读](apps/web/src/shell/useProjectRoute.ts) |
| 改动、保存、重开项目 | [useWorkspace](apps/web/src/core/project/useWorkspace.ts) | [序列化与恢复](apps/web/src/core/project/project.ts) → [项目写入](apps/web/src/core/project/desktop-storage.ts) 和 [素材存储](apps/web/src/core/project/media-store.ts) |
| 调整参考图和提示词 | [画布](apps/web/src/core/canvas/useCanvas.ts) | [卡片连线](apps/web/src/core/canvas/card-links.ts) → [组装生成请求](apps/web/src/core/generation/useGeneration.ts) → [供应商客户端](packages/shared/src/ai-client.ts) |
| 一张宫格图填回多张分镜 | [宫格预览](apps/web/src/core/storyboard/ShotGrid.tsx) | [布局及输入版本](apps/web/src/core/storyboard/pending-grid.ts) → [桌面任务结果](apps/web/src/core/generation/place-engine-result.ts) → [切分与写回](apps/web/src/core/storyboard/shot-grid.ts) |
| 调整剪辑并导出 | [useFilm](apps/web/src/core/film/useFilm.ts) | [时间线计划](apps/web/src/core/film/film-plan.ts) → [浏览器导出](apps/web/src/core/film/export-video.ts) 或 [服务端项目渲染](apps/server/src/render/project.ts) |
| 给团队成员分配权限 | [分剧访问设置](apps/web/src/core/team/SeriesAccess.tsx) | [团队接口](apps/api/src/frameout_api/team_routes.py) → [剧集权限](apps/api/src/frameout_api/team_series.py) |
| 查调用额度和付费来源 | [项目付款设置](apps/web/src/core/team/ProjectPayment.tsx) | [账号转发](apps/server/src/account.ts) · [团队钱包](apps/api/src/frameout_api/wallet.py) · [引擎调用限额](apps/server/src/api-usage.ts) |

## 同一个项目可能保存在哪里

- **本机浏览器**使用浏览器存储保存项目，素材进入 IndexedDB。清除站点数据前先[备份工程](apps/web/src/core/project/project-backup.ts)。
- **桌面端**通过 [Electron 预加载桥接](apps/desktop/src/preload.ts) 读写[本机文件](apps/desktop/src/storage.ts)。桌面端连接账号服务后仍使用本机项目目录。
- **自托管 Web** 在登录且服务端启用存储时，使用 [服务器存储适配器](apps/web/src/core/project/server-storage.ts) 访问 [Express 存储接口](apps/server/src/storage.ts)。首次登录前已有的本机项目可由用户[主动复制](apps/web/src/core/project/upload-local.ts)。退出登录后，页面重新显示本机项目。

## 排查桌面生成任务

先用 [引擎路由](apps/server/src/engine/routes.ts) 和 [任务执行器](apps/server/src/engine/engine.ts) 区分本地排队、供应商执行中和结果待接收。再看 [页面如何接收快照和增量事件](apps/web/src/core/generation/useEngineTasks.ts)。

例如，关掉窗口后再打开，宫格任务已经完成，但分镜仍为空。先看任务 ID、项目 ID 和母图卡片 ID 能否对应，再看原分镜有没有被修改。已改动的分镜会保留，母图可以手动切分。遇到提交结果不确定的情况，[队列核对逻辑](apps/web/src/core/generation/grid-queue.ts) 只读取本机任务。重新发起生成前请先核对供应商记录。

## 企业接入与 Agent

| 入口 | 身份与数据范围 | 实现 |
| --- | --- | --- |
| Web 企业登录 | 登录回调由站点接收，账号服务完成身份绑定 | [Express 回调](apps/server/src/oidc.ts) → [FastAPI OIDC](apps/api/src/frameout_api/oidc.py) |
| 个人令牌 | 自助和代发共用数量与有效期限制，支持按请求编号核对和撤销企业代发 | [个人令牌](apps/api/src/frameout_api/api_tokens.py) · [代发与撤销](apps/api/src/frameout_api/enterprise_tokens.py) |
| 桌面 Agent | 操作桌面应用当前打开的工程 | [本机插件](apps/mcp/src/index.ts) → [Agent 通道](apps/server/src/agent/bridge.ts) → [页面命令](apps/web/src/core/agent/agent-bridge.ts) |
| 远程 MCP | 个人令牌所属账号在服务器上的项目和任务 | [请求鉴权](apps/server/src/mcp.ts) → [HTTP 工具](apps/mcp/src/http.ts) → [引擎 API](apps/server/src/public-api.ts) |

[Express 的路由注册](apps/server/src/app.ts) 决定当前运行模式有哪些可用入口。排查部署配置时，对照 [Compose](compose.yaml)、[配置示例](deploy/.env.example) 和 [预检脚本](tools/check-cloud.mts)。`pnpm cloud:check` 只检查配置，不启动服务。

## 用测试跟一遍

在仓库根目录安装依赖后，选一条与改动相关的路径。账号测试还需要 uv。

```bash
pnpm --filter @frameout/web exec vitest run src/shell/lobby/Lobby.test.tsx
pnpm --filter @frameout/web exec vitest run src/core/storyboard/shot-grid.test.tsx src/core/generation/grid-queue.test.tsx
pnpm --filter @frameout/server exec vitest run src/mcp.test.ts src/cloud-plan.test.ts
(cd apps/api && uv run pytest -q tests/test_oidc.py tests/test_token_expiry.py)
```

提交前按[贡献指南](CONTRIBUTING.md)运行 `pnpm check`。
