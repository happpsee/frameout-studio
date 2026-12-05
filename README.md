# 帧外 FRAMEOUT

全 TypeScript 的 pnpm + Turborepo monorepo：Vite + React 前端、Express 后端、Electron 桌面端，以及前后端与桌面端共用的 `@frameout/shared`。原来的原生页面和 Worker 已迁移，首页、画布、素材卡片、镜头序列、预览和 API 设置均由 React 组件渲染。

## macOS 桌面版

首次启动展示产品介绍，之后启动直接恢复工作台；可从使用指南再次查看介绍。桌面工作台采用紧凑顶栏、左侧工具栏、中央画布和右侧生成面板。素材、镜头计划与版本记录按需打开，空镜头序列默认收起。

双击「帧外.app」直接打开工作台。应用自带前端和本机 Node 服务（由 Electron 的 utilityProcess 运行）。画布、镜头顺序、模型偏好和素材自动保存在 `~/Library/Application Support/FRAMEOUT/storage/`。可从菜单栏「帧外 → 打开数据文件夹」找到它。应用退出时会等待正在保存的项目。单个素材最多保存 100 MiB。供应商链接允许下载时，生成的文件也会存到本机。API Key 默认只在本次运行期间有效；在 API 设置中勾选「在本机钥匙串中记住此 Key」后，Key 经 Electron safeStorage 加密（macOS 由钥匙串保管加密密钥）保存在 `~/Library/Application Support/FRAMEOUT/secrets/`，取消勾选或点「清除所有密钥」即删除。钥匙串不可用时不提供此选项，也不会明文保存。

浏览器版和桌面版各自维护项目列表。要在两者之间迁移，请从工作台下载完整备份，再在目标设备的项目列表恢复。

开发和打包前先完成下节的依赖安装。开发桌面版用 `pnpm dev:desktop`（见下节）；`pnpm desktop` 先完整构建，再以接近正式版的方式运行。运行以下命令生成与当前 Mac 架构对应的本地应用，输出在 `apps/desktop/release/`。

```bash
pnpm build:desktop
```

## 本地启动

需要 Node.js 22.18+（可直接运行 `.ts` 文件）、pnpm 11（版本见 `package.json` 的 `packageManager`），以及 [uv](https://docs.astral.sh/uv/)（管理 `apps/api` 的 Python 3.12 环境和依赖）。在项目根目录运行：

```bash
pnpm install --frozen-lockfile
```

在两个终端中分别启动后端和前端：

```bash
pnpm dev:server
pnpm dev:web
```

前端：http://127.0.0.1:5173 ；后端：http://127.0.0.1:8000 。开发时 Vite 将 `/api` 代理到后端；`dev:server` 用 `node --watch` 直接运行 TypeScript 源码，修改后自动重启。

开发桌面版时，在上面两个终端之外再运行：

```bash
pnpm dev:desktop
```

Electron 窗口直接加载 `dev:web` 的页面，改页面代码会热更新；改 `apps/desktop/src` 下的主进程或 preload 会自动重新打包并重启 Electron。`/api` 请求经 Vite 代理到 `dev:server`。开发时数据存放在 `apps/desktop/.dev-data/`，不碰正式版的项目；可用环境变量 `FRAMEOUT_USER_DATA_DIR` 改到别处，`FRAMEOUT_DEV_URL` 可指定其他页面地址。

FastAPI 后端（`apps/api`）目前只有健康检查，账号、项目等接口从第 3 期起加入。需要时另开一个终端运行 `pnpm dev:api`，地址 http://127.0.0.1:8001 ，接口文档在 `/docs`。首次运行时 uv 会按 `apps/api/uv.lock` 自动创建虚拟环境。

## 构建后运行

```bash
pnpm build
node apps/server/dist/index.cjs
```

`pnpm build` 由 Turborepo 按依赖顺序构建各包并缓存结果：前端在 `apps/web/dist/`，后端用 esbuild 打成单文件 `apps/server/dist/index.cjs`（已内含 Express，运行时不需要 node_modules）。后端同时提供前端静态文件和 API，可用 `HOST`、`PORT` 环境变量改监听地址（默认 127.0.0.1:8000），访问 http://127.0.0.1:8000 即可。此项目目前按单机本地使用设计，未新增账号、多人协作或云端项目存储。

## 目录

```text
apps/
  web/                 @frameout/web：Vite + React 前端
    src/components/    首页、画布、镜头序列、预览、API 设置和下拉控件
    src/hooks/         项目状态、生成流程、画布手势和首页动效
    src/lib/           相机计算、供应商协议、项目序列化、IndexedDB
    src/styles/        原视觉样式与 React 控件适配
    public/assets/     原有图片、字体、图标和来源说明
    vite.config.ts     React、开发代理和 Vitest 配置
  server/              @frameout/server：Express 后端
    src/app.ts         路由、Host/CORS 中间件、静态文件
    src/relay.ts       AI 请求校验、转发、超时和断连处理
    src/config.ts      Origin、大小与时限配置
    src/index.ts       Web 版入口（HOST/PORT）
    scripts/build.ts   esbuild 打包成单文件
  desktop/             @frameout/desktop：Electron 桌面端
    src/main.ts        窗口、IPC、退出保存
    src/preload.ts     向页面暴露 window.frameoutDesktop
    src/server-process.ts  在 utilityProcess 中运行后端，监听本机随机端口
    src/storage.ts / secrets.ts  本地文件读写与钥匙串加密的 Key
    scripts/build.ts   esbuild 打包 main、preload 和服务进程
    scripts/package.ts 打包 macOS 应用
  api/                 @frameout/api：FastAPI 后端，只供 BFF 在内网调用
    src/frameout_api/  应用代码
    tests/             pytest 测试
    scripts/export_openapi.py  导出接口契约到 dist/openapi.json，供 BFF 生成 TS 类型
packages/
  shared/              @frameout/shared：串行队列、DesktopBridge 与 IPC 通道、/api/ai 请求格式与官方地址
turbo.json             构建、类型检查、测试任务及缓存
pnpm-workspace.yaml    工作区与统一依赖版本（catalog）
```

`@frameout/shared` 直接导出 TypeScript 源码，由 Vite、esbuild 和 Vitest 在使用处编译，不需要单独构建。

## 保留的功能

- 首页保留滚动和鼠标动效，适配减少动态偏好。画布从空项目开始，支持上传或生成素材。
- 无限画布平移、以鼠标为锚点缩放、双指缩放转单指平移、素材拖动与选择、拖动取消、适应全部素材、15%～400% 缩放输入。
- 上传本地图片与视频，撤销、重做、删除素材。
- 镜头加入成片、拖动排序、前后移动、每镜 1～15 秒、连续预览与进度定位。
- 图片生成、文生视频、以图片为首帧的视频任务、停止本页等待与继续查询已有任务。
- 浏览器本地保存、刷新恢复。上传素材与生成的文件结果保存到 IndexedDB。

要**换设备继续剪辑**，在工作台顶栏点「备份项目 → 下载完整备份」，保存 `.frameout` 文件。在另一台设备的项目列表点「恢复项目」并选择该文件，会新建一个项目，带回画布、素材、剪辑和版本快照。供应商密钥需在新设备上配置。

「仅导出结构 JSON」保留轻量导出。项目列表也可以读取旧 JSON，媒体能否找回取决于原文件是否仍可用。返回首页再进入画布会保留本页密钥、提示词和撤销记录，并停止当前等待。

成片区提供预览、裁切、配乐、多轨声音和字幕。顶栏的「导出成片」将时间线编码为 H.264 MP4，支持 30 fps、横屏、竖屏或方形画幅，以及 720p、1080p。导出对话框会提示浏览器的编码与音频支持情况。供应商临时链接若无法跨域读取，请先将素材下载并导入。

## 客户端制作流程

| 想完成的事 | 操作入口 |
| --- | --- |
| 把长稿改成可执行的分镜 | 「镜头计划 → 剧本与分镜」支持粘贴或导入 TXT、Markdown，按章节、句读和目标时长在本机拆稿。逐镜编辑景别、光线、运镜、环境声和对白，关联商品参考图，再勾选最多 8 镜预览生成计划。广告简报、商品和目标片长随项目保存。 |
| 对比编剧来稿 | 在「剧本版本」导出当前稿或读入同事修改的 JSON。以导入稿和当前稿逐字段核对，采用单项修改或恢复整稿。 |
| 准备可复用的素材与构图 | 在「素材 → 本机素材库」保存定稿素材并在其他项目复用。素材工具支持手绘、框选标注、裁切、宫格提示与切图回填，以及可调机位、焦距和主体位置的构图预演。也可选择本机 Eagle 的 `.library` 目录，按标签和文件夹寻找原件。 |
| 对画面提问、保持风格一致 | 选中卡片后打开「导演对话」。配置支持 Chat Completions 的模型后可连续提问，视觉模型每轮最多查看 4 张选中图片，「点评所选画面」可显示模型给出的问题区域及可复制的局部修改提示词。回复可保存为画布笔记。「一致性 → 本机制作规范」可保存、套用或用文件交换统一设定。 |
| 控制生成费用 | 在预览计划中检查缺失素材、依赖及各步估价，可设置本批预估限额，并在核对供应商记录后集中重试失败项。项目列表的「生成用量」可按时间、项目、供应商和模型筛选。费用以供应商账单为准。 |
| 录音、转写或交给剪辑师 | 打开成片区的「声音与交付」录制旁白、导入或导出 SRT，或下载含原始素材、MLT 工程及 SRT 的 ZIP。解压后用 Shotcut 续剪，并复核调色、画面裁切、淡变和字幕样式。macOS 客户端支持系统音色配音，离线转写需要本机安装 whisper.cpp 的 `whisper-cli` 并选取模型。 |
| 请客户只看成片并反馈 | MP4 导出完成后点「下载只读审片包」。将 ZIP 交给收件人，对方解压并打开 `review.html` 即可看成片、逐镜写意见。将返回的 JSON 合并进时间线的「审片意见」，可回复或标记解决。项目列表的「审片待办」可直接打开待处理镜头。 |
| 换工具或设备 | 完整 `.frameout` 备份用于继续制作。项目列表的「恢复项目」也支持开源 Tapnow Studio V2.6-1 导出的 2.5.7 项目 JSON 和 2.8 选区 JSON，以及 BeefTV 的 LibTV / TapNow 中转 JSON。导入摘要会列出支持的连线、未识别的节点和外部素材链接。 |

在桌面「项目素材 → 批量 AI 超分」里读取本机 ComfyUI 的模型列表，勾选输入素材和放大模型后开始处理。放大结果另存为画布卡片，失败项可单独重试。需要先启动自己的 ComfyUI，并将所选权重放入该实例的 `models/upscale_models` 目录。图片直接处理。短视频使用 ComfyUI 内置视频节点和本机 FFmpeg、ffprobe 分段处理，支持恒定帧率 H.264 MP4，每条最长 10 秒、最多 240 帧，单帧最多 207 万像素。结果会校验放大尺寸、帧数、帧率和音轨。

桌面素材工具里的「字幕区域修补」使用本机 FFmpeg 的 `delogo` 滤镜。拖框选定视频中的固定字幕区域后，结果会作为新视频加入画布。遮挡人物或移动纹理时，建议逐帧检查修补效果。

## 生成接口

### 镜头计划与版本记录

画布右上角的「镜头计划」支持每行输入一个镜头，预览图片生成步骤，也可选择在图片完成后继续生成视频。检查计划后点击开始，会先保存一个版本，再按依赖顺序执行，最多编排 8 个镜头。计划使用创建时的模型参数和当前填写的密钥。

暂停保留完成的素材和已取得的视频任务号，继续时查询原任务。没有取得结果的图片请求或没有任务号的视频请求，需要先核对供应商记录，再手动确认是否重新生成。刷新或重启后计划恢复为暂停状态，执行记录和已完成步骤随项目保存。

「版本记录」保留最近 8 个画布与镜头编排快照，显示新增、移除和修改的素材数量。恢复前自动备份当前状态，并暂停计划。快照复用已保存的媒体引用，密钥不进入计划、快照或导出的项目文件。浏览器清除本地素材后，快照中的媒体引用也会失效。

要**切换单镜版本**，选中成片时间线上的镜头。如果有多个生成版本，在「镜头版本」里选择并预览，点「用于此镜头」替换该镜的画面。剪辑顺序、声音和字幕继续沿用。

要**复用制作流程**，在画布选择要复用的生成卡片，在「镜头计划」里保存为工作流模板。打开同一设备上的另一个项目，选用模板，将输入绑定到新项目的素材或便签。先预览模型与步骤，再开始生成。

### 镜头一致性

输入框上方的「一致性」用于让同一角色、服装和画风贯穿各个镜头，对之后的单次生成和镜头计划都生效，并随项目保存。

- 统一设定：一段文字（最多 1000 字），附加在每次图片与视频生成的提示词末尾。
- 参考图：在画布上选中图片，点「设为参考」，最多 4 张，画布上以「参考」标记。生成图片时，参考图缩到最长边 1536 像素、转为 JPEG 后随请求发送。火山方舟放在 `/images/generations` 的 `image` 字段（Seedream 5.0 pro/flash 最多 10 张，其他最多 14 张）；OpenAI 改走 JSON 形式的 `/images/edits`（`images` 数组），`gpt-image-1.5` 另加 `input_fidelity: high` 以保留面部特征。自定义兼容服务只附加统一设定。生成视频时以所选图片为首帧，不另传参考图。

点击画布右上角「API 设置」配置自己的供应商。OpenAI 配置提供图片生成；火山方舟提供图片与异步视频协议；自定义兼容服务使用浏览器直连，需要供应商支持相应接口与跨域。模型名可以修改，实际可用模型与参数取决于账户权限。

后端提供：

| 接口 | 用途 |
| --- | --- |
| `GET /api/health` | 服务健康检查 |
| `POST /api/ai` | 按供应商协议转发图片、导演对话（`/chat/completions`）、视频任务提交与查询 |

`/api/ai` 沿用 `{ provider, baseUrl, apiKey, path, method, body? }` 请求格式。后端仅向 OpenAI 和火山方舟的官方地址及允许路径转发；不跟随重定向，不自动重试付费请求。默认请求上限 16 MiB、图片请求总时限 300 秒、其他请求 90 秒。

浏览器版的 Key 仅保留在页面内存并用于当次请求，不写入 localStorage、IndexedDB、项目 JSON 或后端文件，刷新后补填 Key。桌面版仅在用户勾选后加密保存到本机（见上文）。未配置 Key 时点生成会直接打开 API 设置并保留提示词，设置里提供 OpenAI 与火山方舟控制台的获取入口。后端不会记录请求正文或转发浏览器 Cookie、站点身份头。密钥清除和连接测试取消均有回归测试。

视频停止等待后保留已取得的任务号；刷新后需补填相同供应商的 Key，再继续查询原任务。未取得任务号时提示先到供应商后台核对，不自动再次提交。停止本地等待不等于取消供应商任务，已经提交的请求仍可能计费。供应商返回的临时媒体链接可能失效，请及时下载。

接口只接受来自本站页面的请求，前端和后端要部署在同一个地址下。`FRAMEOUT_FRONTEND_DIST` 可指定其他前端构建目录。配置示例见 `apps/server/.env.example`，应用不会自动加载 `.env`，请使用 shell 环境变量。

## 验证

```bash
pnpm check
```

`pnpm check` 依次跑格式检查（Prettier）、代码检查（TS 包用 ESLint，`apps/api` 用 ruff）、类型检查和全部测试，改完代码后必须通过。各项也可单独运行：`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test`；Turborepo 对未改动的包直接使用缓存结果。

前端测试覆盖相机计算、手势取消与提交、双指转单指、历史操作、镜头排序与时长、浏览器媒体恢复、生成停止及续查、配置密钥隔离、下拉框键盘导航。后端测试覆盖协议校验、大小限制、错误脱敏、超时、断连取消、Cookie 隔离、Host 校验和静态文件（含软链接与路径穿越）。

生成与导演对话的自动化测试使用模拟供应商响应。本地工具可用独立的小项目验收。例如，在时间线里将同一张图片放入两个镜头，导出成片和只读审片包，用浏览器打开包里的 `review.html`，给第二镜添加意见并下载 JSON。回到帧外合并该文件，可以从「审片待办」打开第二镜，再将该意见标记为已解决。

参考：[Vite 官方文档](https://vite.dev/guide/)、[React 官方文档](https://react.dev/learn/creating-a-react-app)、[Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)、[OpenAI 图片接口](https://developers.openai.com/api/reference/resources/images/methods/generate)。素材来源说明保留在 `apps/web/public/assets/`。

## 公网部署

服务器部署文件和 HTTPS 配置见 [部署说明](deploy/README.md)。可用于国内云厂商的香港节点，或满足备案要求的大陆节点；需填入实际域名后部署。
