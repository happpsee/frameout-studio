# 帧外 FRAMEOUT

[English](README.md) · 简体中文

[![check](https://github.com/happpsee/frameout-studio/actions/workflows/check.yml/badge.svg)](https://github.com/happpsee/frameout-studio/actions/workflows/check.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md) [![DeepWiki 中文代码地图](https://img.shields.io/badge/DeepWiki-CodeMap-2563EB.svg)](https://deepwiki.com/search/7fa6f61b-6f7b-41a3-b163-650515a04f11)

![帧外产品介绍页，「拍一场好戏」标题旁是森林中的宇航员](.github/images/product-intro.webp)

帧外是一个本地优先的 AI 视频创作画布。用你自己的 API Key 生成图片和视频镜头，在无限画布上摆开比较，排成一条片子，在本机导出 MP4。

项目和素材保存在你自己的浏览器或电脑里。没有账号，没有云端，生成费用由你直接付给供应商。

可以在浏览器中使用，也可以在 macOS 或 Windows 上运行桌面版。两个版本都支持简体中文和英文。首次打开时，应用会按系统语言偏好选择界面语言，没有匹配项时使用英文。点击顶部的语言按钮可以切换，应用会在本机记住你的选择。

![一个真实的帧外项目在无限画布上缩小后的全貌：115 张图片和视频排成几列，参考图到镜头之间连着线](.github/images/canvas.webp)

_一个真实项目在无限画布上的全貌：115 个素材，每张参考图和用它生成的镜头之间都连着线，一屏看全。_

![成片预览中的镜头画面、进度条和播放控件](.github/images/film-preview.webp)

_导出前，可以连续预览镜头，也可以拖动进度条查看某个瞬间。_

## 现在能做什么

- **画布**：图片卡片、视频卡片、文本和脚本卡片。卡片之间的连线表示来源：哪张图是参考图，哪张图是视频的首帧，哪段文字进了提示词。支持多选、框选、排成网格或一行一列、一键整理、列表视图、撤销和重做，缩放范围 15%～400%。
- **生成**：文字生成图片，文字生成视频，以一张图片为首帧生成视频。参考图可以标明用途（角色、场景、道具、风格）；一段“统一设定”会附在每次生成的提示词后面，让人物和画风在各个镜头里保持一致。
- **价格**：生成前显示预估费用。目前只有火山方舟的默认模型有价格表，其他模型不显示，不会瞎猜。
- **脚本到镜头**：脚本卡片每行写一个镜头，可以整组生成，一次最多 8 个，可以暂停和继续。
- **成片**：把镜头加入成片，排序，调每个镜头的时长，预览，导出 MP4（16:9、9:16、1:1，720p 或 1080p，30 帧）。视频片段自带的声音会保留，也可以从别的视频里取一段声音来替换或叠加。
- **项目**：多个项目，自动保存，每个项目保留最近 8 个版本。
- **让 Claude 操作**（仅桌面版）：一个 Claude Code 插件，Claude 可以直接读项目、看画面、生成、编排和导出，不用点界面。见下面的“Agent 插件”。

画布上的操作方法在应用里的“使用指南”中。

## 客户端制作与交付

| 想完成的事               | 操作入口                                                                                                                                                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 把长稿改成可执行的分镜   | 「镜头计划 → 剧本与分镜」支持粘贴或导入 TXT、Markdown，按章节、句读和目标时长在本机拆稿。逐镜选择景别、机位、运镜、光线、调色、转场、配乐情绪、音效和对白语气，关联商品参考图，再勾选最多 8 镜预览生成计划。广告简报、商品和目标片长随项目保存。                                               |
| 对比编剧来稿             | 在「剧本版本」导出当前稿或读入同事修改的 JSON。以导入稿和当前稿逐字段核对，采用单项修改或恢复整稿。                                                                                                                                                              |
| 准备可复用的素材与构图   | 在「素材 → 本机素材库」保存定稿素材并在其他项目复用。素材工具支持手绘、框选标注、裁切、宫格提示与切图回填，以及可调机位、焦距和主体位置的构图预演。也可选择本机 Eagle 的 `.library` 目录，按标签和文件夹寻找原件。                                               |
| 对画面提问、保持风格一致 | 选中卡片后打开「导演对话」。配置支持 Chat Completions 的模型后可连续提问，视觉模型每轮最多查看 4 张选中图片，「点评所选画面」可显示模型给出的问题区域及可复制的局部修改提示词。回复可保存为画布笔记。「一致性 → 本机制作规范」可保存、套用或用文件交换统一设定。 |
| 控制生成费用             | 在预览计划中检查缺失素材、依赖及各步估价，可设置本批预估限额，并在核对供应商记录后集中重试失败项。项目列表的「生成用量」可按时间、项目、供应商和模型筛选。费用以供应商账单为准。                                                                                 |
| 录音、转写或交给剪辑师   | 打开成片区的「声音与交付」录制旁白、导入或导出 SRT，或下载含原始素材、MLT 工程及 SRT 的 ZIP。解压后用 Shotcut 续剪，并复核调色、画面裁切、淡变和字幕样式。macOS 客户端支持系统音色配音，离线转写需要本机安装 whisper.cpp 的 `whisper-cli` 并选取模型。           |
| 请客户只看成片并反馈     | MP4 导出完成后点「下载只读审片包」。将 ZIP 交给收件人，对方解压并打开 `review.html` 即可看成片、逐镜写意见。将返回的 JSON 合并进时间线的「审片意见」，可回复或标记解决。项目列表的「审片待办」可直接打开待处理镜头。                                             |
| 换工具或设备             | 完整 `.frameout` 备份用于继续制作。项目列表的「恢复项目」也支持开源 Tapnow Studio V2.6-1 导出的 2.5.7 项目 JSON 和 2.8 选区 JSON，以及 BeefTV 的 LibTV / TapNow 中转 JSON。导入摘要会列出支持的连线、未识别的节点和外部素材链接。                                |

在桌面「项目素材 → 批量 AI 超分」里读取本机 ComfyUI 的模型列表，勾选输入素材和放大模型后开始处理。放大结果另存为画布卡片，失败项可单独重试。需要先启动自己的 ComfyUI，并将所选权重放入该实例的 `models/upscale_models` 目录。图片直接处理。短视频使用 ComfyUI 内置视频节点和本机 FFmpeg、ffprobe 分段处理，支持恒定帧率 H.264 MP4，每条最长 10 秒、最多 240 帧，单帧最多 207 万像素。结果会校验放大尺寸、帧数、帧率和音轨。

桌面素材工具里的「字幕区域修补」使用本机 FFmpeg 的 `delogo` 滤镜。拖框选定视频中的固定字幕区域后，结果会作为新视频加入画布。遮挡人物或移动纹理时，建议逐帧检查修补效果。

## 现状

项目还很早期，由一个人开发。下面是各部分的真实状态。

| 部分                       | 状态                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| 画布、生成、成片导出       | 可用。自动化测试用的是模拟的供应商响应                                                                   |
| macOS 桌面版               | 可用，需要自己构建。应用只做了本机临时签名，没有经过 Apple 公证，拷到别的 Mac 上会被系统拦截             |
| 桌面版的生成任务           | 交给本机的任务引擎执行：切换页面或关掉窗口不会中断，结果在下次打开项目时放回画布。退出应用后任务不会继续 |
| Agent 插件                 | 实验中（0.1.0），仅桌面版                                                                                |
| 自定义兼容服务             | 实验中。能不能用取决于对方的接口和跨域设置                                                               |
| 公网部署（Docker + Caddy） | 配置已经写好，还没有在真实服务器上验证过                                                                 |
| Windows 桌面版             | 支持本机构建便携应用。Windows x64 构建及启动由 GitHub Actions 验证                                       |
| Linux 桌面版               | 尚未支持                                                                                                 |
| 账号、云端同步、多人协作   | 还没做。`apps/api`（FastAPI）目前只有一个健康检查接口                                                    |

导出成片需要浏览器支持 WebCodecs，请用最新版的 Chrome 或 Edge，或者用桌面版。

画布上使用 AI 拆分镜后，点镜头卡片的「镜头设置」即可修改导演预填的参数。可从建议中选择，也可自行输入。留空的字段不会写入提示词。切换「生图提示词」和「视频提示词」可在本机预览，勾选「只用手写提示词」会跳过该镜头的自动改写。编辑和保存不收费。

## 支持的供应商

| 供应商               | 图片 | 视频   | 参考图 | 请求怎么发出去                    |
| -------------------- | ---- | ------ | ------ | --------------------------------- |
| OpenAI               | 支持 | 不支持 | 支持   | 经后端的 `/api/ai` 转发到官方地址 |
| 火山方舟             | 支持 | 支持   | 支持   | 经后端的 `/api/ai` 转发到官方地址 |
| fal · FLUX.1 Schnell | 支持 | 不支持 | 不支持 | 经后端转发到 fal 官方地址         |
| ImagineArt           | 支持 | 不支持 | 仅 2.0，最多 3 张 | 经后端转发到官方地址 |
| 自定义兼容服务       | 支持 | 支持   | 不支持 | 浏览器直接请求，需要对方允许跨域  |

可选的模型在“API 设置”里，实际能用哪些取决于你的账户权限。

使用 FLUX.1 Schnell 文生图时，在「API 设置」里选 fal 并填自己的 Key。生成费用由 fal 收取。

在「API 设置」里选 ImagineArt，填写[自己的 Key](https://platform.imagine.art/keys)。2.0、1.5、1.5 Pro 和 Z-Image Turbo 都支持文生图。使用 2.0 时最多可附 3 张参考图，应用会先通过签名地址将本地图片直接上传到 ImagineArt，再切换到编辑模式。生成费用由 ImagineArt 收取。每次生成只提交一次，仅重试状态查询。若结果不明，请先到 [ImagineArt 控制台](https://platform.imagine.art/) 核对账单。

在桌面版「API 设置」里可导入视频服务 JSON 清单。确认完整连接地址后再保存，填写的 Key 会绑定这个地址和鉴权方式。以前保存过的自定义服务 Key 需要重新填写一次。价格以服务商为准。清单字段和示例见[部署文档](deploy/README.md#自定义视频服务清单)。

### API Key 放在哪

- **浏览器版**：Key 只在页面的内存里，刷新后要重新填。不会写进 localStorage、IndexedDB 或项目文件。
- **桌面版**：默认也只在本次运行期间有效。勾选“在本机加密保存此 Key”后，Electron safeStorage 使用 macOS 钥匙串或 Windows DPAPI 保护密钥。系统加密服务不可用时，这个选项会隐藏。
- **后端**：不保存 Key。任务引擎只把 Key 放在内存里，不写进任务文件。

### 付费请求的规则

生成是花钱的，所以这几条在代码里是硬规则：

- 不自动重发可能已经扣费的请求。只有供应商明确表示没有执行（429、503）时才重试。
- 视频任务先保存供应商给的任务号，再开始查询。应用重启后凭任务号继续查，不重新提交。
- 应用在请求中途退出时，这个任务标为“中断”，由你决定要不要重新生成。
- 只有还在排队的任务可以取消。已经发出去的会跑到结束，因为钱已经花了。

## 快速开始

需要 Node.js 22.18 以上和 pnpm 11。

```bash
pnpm install --frozen-lockfile
```

开两个终端，分别启动后端和前端：

```bash
pnpm dev:server
```

```bash
pnpm dev:web
```

打开 http://127.0.0.1:5173 ，点“API 设置”填入供应商的 Key，就可以生成了。后端在 http://127.0.0.1:8000 ，开发时前端会把 `/api` 请求转给它。

### macOS 和 Windows 桌面版

开发时，在上面两个终端之外再开一个：

```bash
pnpm dev:desktop
```

在目标平台上执行以下命令，按本机架构打包到 `apps/desktop/release/`。

```bash
pnpm build:desktop
```

- **macOS**：打开输出目录中的 `帧外.app`。项目数据保存在 `~/Library/Application Support/FRAMEOUT/`。
- **Windows**：在 PowerShell 中运行上面的打包命令。x64 机器上，打开 `apps/desktop/release/帧外-win32-x64/FRAMEOUT.exe`。分发或移动时请复制整个应用目录。也可从 [Windows desktop 构建记录](https://github.com/happpsee/frameout-studio/actions/workflows/windows-desktop.yml) 下载 `FRAMEOUT-windows-x64`，完整解压后运行。数据保存在 `%APPDATA%\FRAMEOUT\`，可从“文件 → 打开数据文件夹”访问。

数据目录中的 `storage/` 保存项目和素材，`secrets/` 保存加密后的 Key，`tasks/` 保存生成任务。开发时的数据在 `apps/desktop/.dev-data/`，和正式版互不影响。单个素材最大 100 MiB。浏览器版和桌面版的数据是分开的。

### 构建后运行

```bash
pnpm build
```

```bash
node apps/server/dist/index.cjs
```

后端同时提供前端页面和接口，默认监听 `127.0.0.1:8000`，可以用环境变量 `HOST` 和 `PORT` 修改。部署到服务器的做法见 [deploy/README.md](deploy/README.md)。

## Agent 插件

让 Claude Code 通过帧外自己的接口操作桌面版，而不是点击界面。帧外桌面版要开着，并且打开了一个项目。

```bash
pnpm --filter @frameout/mcp build
```

```bash
claude plugin marketplace add ./
```

```bash
claude plugin install frameout@frameout-local
```

提供 12 个工具：

| 工具                                            | 用途                                                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| `list_projects`、`open_project`                 | 列出项目，打开项目                                                               |
| `get_project`                                   | 读取卡片、连线、文本、成片、音频轨和花费                                         |
| `view_card`、`check_video`                      | 看一张卡片的画面；检查视频有没有画面僵住、声音有没有问题                         |
| `import_media`、`extract_frame`                 | 把本机的图片或视频导入画布；从视频里取一帧                                       |
| `generate_image`、`generate_video`、`wait_card` | 生成图片和视频，等待完成。可以先只报价（`dryRun`），不生成                       |
| `edit_project`                                  | 成批修改连线、文本、成片顺序和音频轨。带版本号校验，整批要么全部生效，要么都不改 |
| `export_film`                                   | 导出 MP4 到本机                                                                  |

插件还带一个 `frameout-film` skill，写了用这些工具做一条短片的完整流程。

## 代码结构

全 TypeScript 的 pnpm + Turborepo monorepo。

```text
apps/
  web/        Vite + React 前端，画布用 React Flow。代码地图见 apps/web/src/README.md
  server/     Express 后端：前端页面、/api/ai 转发、任务引擎、Agent 通道
  desktop/    Electron 桌面端：窗口、本机存储、钥匙串
  mcp/        给 Claude Code 用的 MCP 服务，构建后放进 plugins/frameout
  api/        FastAPI 骨架，目前只有健康检查
packages/
  shared/     供应商客户端、请求格式、桌面端和页面之间的约定
plugins/
  frameout/   Claude Code 插件：MCP 配置和 frameout-film skill
deploy/       Docker + Caddy 部署文件
```

后端的接口：

| 接口              | 用途                                                                        |
| ----------------- | --------------------------------------------------------------------------- |
| `GET /api/health` | 健康检查                                                                    |
| `POST /api/ai`    | 把图片和视频请求转发到 OpenAI、火山方舟的官方地址。不跟随重定向，不自动重试 |
| `/api/tasks`      | 任务引擎：提交、查询、取消、事件流。仅桌面版开启                            |
| `/api/agent`      | Agent 通道。仅桌面版开启，需要应用每次启动时生成的令牌                      |

接口只接受来自本站页面的请求。请求体默认上限 16 MiB，图片请求最长等 300 秒，其他请求 90 秒。

## 检查

```bash
pnpm check
```

依次跑格式检查、ESLint（`apps/api` 用 ruff）、类型检查和全部测试，CI 跑的是同一个命令。`apps/api` 的检查需要先装好 [uv](https://docs.astral.sh/uv/)。

## 参与贡献

欢迎 Issue 和 PR。开发环境、检查命令和 PR 约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。不知道从哪开始，可以看带 [`good first issue`](https://github.com/happpsee/frameout-studio/labels/good%20first%20issue) 标签的 Issue。

## 许可证

[MIT](LICENSE)。

导出用到 [mediabunny](https://github.com/Vanilagy/mediabunny)（MPL-2.0，未修改）。示例图片和字体的来源与许可见 `apps/web/public/assets/SOURCES.md`。
