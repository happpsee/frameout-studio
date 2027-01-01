# FRAMEOUT 代码地图

[打开 DeepWiki 中文导览](https://deepwiki.com/search/7fa6f61b-6f7b-41a3-b163-650515a04f11) · [浏览 DeepWiki](https://deepwiki.com/happpsee/frameout-studio) · [前端目录](apps/web/src/README.md) · [自托管配置](deploy/README.md)

DeepWiki 的索引可能晚于代码更新。下面的链接都指向正在浏览的分支或提交。第一次读项目，建议从 [Studio](apps/web/src/core/Studio.tsx) 打开一个镜头，沿着它的卡片 ID 追到成片。

```mermaid
flowchart TB
    Lobby["项目大厅"] --> Studio["React 工作台"]
    DesktopAgent["本机 Agent"] -->|桌面通道| Studio
    Studio --> Canvas["画布与分镜"]
    Canvas --> Film["时间线与本机导出"]
    Studio --> Storage{"项目存储"}
    Storage --> Browser["浏览器"]
    Storage --> Electron["桌面目录"]
    Storage -->|自托管| Files["服务器目录"]
    Studio -->|生成与查询| App["Express 服务"]
    RemoteAgent["远程 MCP"] --> App
    App --> Engine["任务引擎"]
    Engine --> Providers["供应商或网关"]
    App -->|转发| Providers
    App -->|账号与团队| API["FastAPI"]
    API --> Database["SQLite 或 PostgreSQL"]
```

## 从操作找到源码

| 操作 | 入口 | 接下来读什么 |
| --- | --- | --- |
| 搜索并打开项目 | [ProjectSearch](apps/web/src/shell/lobby/ProjectSearch.tsx) | [大厅的筛选范围](apps/web/src/shell/lobby/Lobby.tsx) → [项目路由与预读](apps/web/src/shell/useProjectRoute.ts) |
| 改动、保存、重开项目 | [useWorkspace](apps/web/src/core/project/useWorkspace.ts) | [序列化与恢复](apps/web/src/core/project/project.ts) → [项目写入](apps/web/src/core/project/desktop-storage.ts) 和 [素材存储](apps/web/src/core/project/media-store.ts) |
| 调整参考图和提示词 | [画布](apps/web/src/core/canvas/useCanvas.ts) | [卡片连线](apps/web/src/core/canvas/card-links.ts) → [组装生成请求](apps/web/src/core/generation/useGeneration.ts) → [供应商客户端](packages/shared/src/ai-client.ts) |
| 撤销分镜描述 | [生成输入框](apps/web/src/core/generation/CardPrompt.tsx) | 输入框默认跟随已保存的镜头描述。用户输入草稿后，撤销其他编辑不会覆盖草稿。保存描述后再次跟随项目历史。 |
| 在弹窗里按删除键 | [画布快捷键](apps/web/src/core/canvas/useStudioShortcuts.ts) | [参考线删除](apps/web/src/core/canvas/FlowStage.tsx)和[时间线按键](apps/web/src/core/film/FilmTimeline.tsx)各自处理键盘事件。复现时检查当前焦点、弹窗和工作台是否可见。 |
| 一张宫格图填回多张分镜 | [宫格预览](apps/web/src/core/storyboard/ShotGrid.tsx) | [布局及输入版本](apps/web/src/core/storyboard/pending-grid.ts) → [桌面任务结果](apps/web/src/core/generation/place-engine-result.ts) → [切分与写回](apps/web/src/core/storyboard/shot-grid.ts) |
| 调整剪辑并导出 | [useFilm](apps/web/src/core/film/useFilm.ts) | [时间线计划](apps/web/src/core/film/film-plan.ts) → [浏览器导出](apps/web/src/core/film/export-video.ts) 或 [服务端项目渲染](apps/server/src/render/project.ts) |
| 分享和撤回成片 | [导出完成后的表单](apps/web/src/core/film/ShareFilm.tsx) · [我的成片分享](apps/web/src/shell/settings/FilmShares.tsx) | [读取分享限制](apps/web/src/core/film/sharing-policy.ts) → [账号转发](apps/server/src/account.ts) → [创建、查看和撤回](apps/api/src/frameout_api/share_routes.py) |
| 导出项目用量明细 | [用量报告](apps/web/src/shell/lobby/UsageReport.tsx) | [按项目归集并生成 CSV](apps/web/src/shell/lobby/usage-report.ts) · [用量记录去重](apps/web/src/core/generation/usage-history.ts) |
| 邀请团队成员 | [创建者面板](apps/web/src/core/team/TeamInvitations.tsx) · [收件人确认](apps/web/src/core/team/JoinInvitation.tsx) | [重发和取消](apps/web/src/core/team/useInvitations.ts) → [团队接口](apps/api/src/frameout_api/team_routes.py) → [名额和邀请记录](apps/api/src/frameout_api/teams.py) |
| 给团队成员分配权限 | [分剧访问设置](apps/web/src/core/team/SeriesAccess.tsx) · [冲突与草稿](apps/web/src/core/team/useSeriesDrafts.ts) | [剧集接口](apps/api/src/frameout_api/series_routes.py) → [剧集权限](apps/api/src/frameout_api/team_series.py) · [离队清理](apps/api/src/frameout_api/team_assignments.py) |
| 分配、交付和审片 | [分集成片](apps/web/src/core/team/TeamEpisodes.tsx) · [交付预检](apps/web/src/core/team/EpisodeDelivery.tsx) · [审片播放器](apps/web/src/core/team/EpisodeReview.tsx) | [视频转发](apps/server/src/episode-media.ts) → [交付接口](apps/api/src/frameout_api/episode_routes.py) → [分工与修订](apps/api/src/frameout_api/team_episodes.py) |
| 发布和比对团队资产 | [资产库](apps/web/src/core/team/TeamLibrary.tsx) · [版本对比](apps/web/src/core/team/TeamVersionDialog.tsx) | [发布与下载](apps/web/src/core/team/team-library.ts) → [资产接口](apps/api/src/frameout_api/library_routes.py) → [版本和图片权限](apps/api/src/frameout_api/team_library.py) |
| 查调用额度和付费来源 | [项目付款设置](apps/web/src/core/team/ProjectPayment.tsx) | [账单刷新与转入确认](apps/web/src/core/team/TeamWallet.tsx) · [团队钱包](apps/api/src/frameout_api/wallet.py) · [引擎调用限额](apps/server/src/api-usage.ts) |

## 从时间线追到本机导出

- **缩略图一直空白**。从[镜头轨道](apps/web/src/core/film/TimelineLanes.tsx)和[裁剪窗口](apps/web/src/core/canvas/TrimDialog.tsx)追到[素材缓存](apps/web/src/core/film/timeline-media.ts)。同一卡片、地址和采样区间共享读取。最后一个使用者卸载后释放缩略图，跳过排队中的旧请求。单次[加载和定位](apps/web/src/core/video-event.ts)最多等 15 秒，失败后重新打开可以重试。
- **缩略图与镜头不符**。超过 30 秒的素材按镜头附近的区间取帧。用源视频秒数减去 `strip.offset` 再定位到缩略图。短于半秒的镜头单独取帧。[定格分析](apps/web/src/core/agent/video-check.ts)返回源视频时间，[镜头设置](apps/web/src/core/film/TimelineInspector.tsx)按当前镜头可剪时长给出建议。
- **画布上剪一段**。从[选区拖动和键盘微调](apps/web/src/core/canvas/TrimSelection.tsx)追到[播放控制](apps/web/src/core/canvas/useTrimPreview.ts)和[创建片段](apps/web/src/core/canvas/derived-cards.ts)。剪辑失败后窗口保留选区，可直接重试。整片预览最多取 320 张缩略图，定格分析仍扫描整片。
- **跳过镜头后声音错位**。先看[播放计划](apps/web/src/core/film/film-plan.ts)中的 `skipped`，再查每段声音和字幕的 `follow.shotId`。预览和本机导出都按可播放的镜头重新定位。跟随缺失镜头的内容会一起跳过，独立轨道的绝对时间不变。找回素材后，原剪辑仍在。
- **取消导出后仍在等视频**。从[导出操作](apps/web/src/core/film/useFilmExport.ts)跟踪 `AbortSignal` 到[编码与后备解码](apps/web/src/core/film/export-video.ts)。浏览器用视频元素取帧时，取消会中止事件等待，并释放临时地址。

### 录音、台词识别与服务端成片

- **同一段录音用了两次**。在[识别确认框](apps/web/src/core/film/SpeechReview.tsx)对照成片时间和源素材时间。两段声音可以落在同一位置，却取自原文件的不同区间。[区间计算](apps/web/src/core/film/recognize-lines.ts)排除静音和被替换的原声，再按成片与源素材时长裁切。[音频读取与字幕定位](apps/web/src/core/film/speech-media.ts)把返回时间换算回镜头或音轨。
- **停止后如何核对费用**。每个选区单独发往[语音代理](apps/server/src/transcribe.ts)，使用[个人语音 Key](apps/web/src/core/voice/voices.ts)。每段识别完成且素材仍匹配时，立即写入字幕。停止时代理会断开上游连接，已经受理的请求仍可能计费，应先到供应商查用量。失败不会自动重发。需要离线转写时，从桌面[声音与剪辑交付](apps/web/src/core/film/FilmDeliveryDialog.tsx)选择本机 Whisper。
- **使用新版旁白时提示保存失败**。[旁白面板](apps/web/src/core/film/Narration.tsx)通过[专用导入回调](apps/web/src/core/canvas/useFileImport.ts)等待[媒体写入](apps/web/src/core/project/media-store.ts)成功后才替换音轨。请保持面板打开，检查存储后再次点击「使用此版旁白」。重试沿用同一份试听，原音轨保持到写入成功。关闭面板或刷新会丢失尚未保存的试听。
- **有旁白的项目无法渲染**。从[录音器](apps/web/src/core/film/Narration.tsx)到[项目渲染](apps/server/src/render/project.ts)核对保存的媒体类型。浏览器可能写入 `audio/webm;codecs=opus`。服务端验证完整类型后按基础类型暂存，原文件不变。
- **连续短镜头少了尾镜**。[浏览器](apps/web/src/core/film/export-geometry.ts)和[服务端 FFmpeg](apps/server/src/render/ffmpeg.ts)共用[累计帧边界](packages/shared/src/cut-frames.ts)。例如 40 个 0.55 秒的镜头按 30 fps 导出，第 21 镜在 11 秒处开始，总计 660 帧。每镜至少一帧，极低帧率下总时长可能增加。

### 字幕与剪辑交接

| 现象 | 先查哪里 | 怎么验证 |
| --- | --- | --- |
| SRT 时间和原工程不同 | [字幕导入导出](apps/web/src/core/film/SubtitleExchange.tsx) → [播放计划](apps/web/src/core/film/film-plan.ts) | 成片跳过缺失或未完成的镜头，后续跟随镜头的字幕会提前。自由字幕保留绝对时间，超出成片的部分会截掉。补素材时可另存完整时间线。 |
| 字幕导入提示编码或分段错误 | [SRT 解析](apps/web/src/core/film/srt.ts) | 使用 UTF-8 或带字节序标记的 UTF-16。相邻时间码之间请留一个空行。整份通过后才追加，关闭弹窗会忽略迟到的文件。 |
| 英文界面交付给剪辑师 | [交付面板](apps/web/src/core/film/FilmDeliveryDialog.tsx) → [Shotcut 打包](apps/web/src/core/film/edit-delivery.ts) | 界面语言决定轨道名和默认旁白音色，手动选择优先。解压 ZIP，检查素材名、字幕原文及双语 HANDOFF.txt。 |
| 离开项目时仍在录音 | [工作台](apps/web/src/core/Studio.tsx) → [时间线](apps/web/src/core/film/FilmTimeline.tsx) → [录音器](apps/web/src/core/film/Narration.tsx) | 退出项目时面板关闭，录音轨结束。授权稍后返回时也会释放音轨。检查本机 Whisper 时要区分读取素材和桌面转写两个阶段。 |
| 精剪重复创建工程 | [精剪连接与同步](apps/web/src/core/fine-cut/FineCut.tsx) → [MediaKit 代理](apps/server/src/mediakit.ts) | 同一工作区使用同一连接时复用进行中的创建请求。关闭会停止素材传输，已经提交的创建仍可能成功。若创建响应丢失，先在服务商处确认工程。 |
| 精剪里仍是旧对白 | [素材列表](apps/web/src/core/fine-cut/film-materials.ts) → [同步测试](apps/web/src/core/fine-cut/fine-cut.test.ts) | 新版字幕 ID 根据整份 SRT 生成。首次打开旧工程时可能多上传一份字幕，原素材保留。核对素材列表和实际使用的字幕轨。 |

### 企业渲染的重启和清理

1. [应用启动](apps/server/src/app.ts)后，[公开 API](apps/server/src/public-api.ts)等待生成任务加载完成。[渲染队列](apps/server/src/render/renders.ts)按提交时间恢复待处理作业。重启前正在运行的作业会标为 `RESTART_INTERRUPTED`，不会自动重跑。
2. 若少了一条记录，先检查 [JSON 读取与校验](apps/server/src/render/record.ts)。损坏记录会留在原目录并跳过，其余记录仍可查询。遇到 `RENDER_STORAGE` 时检查目录权限和磁盘空间，先保留现场再处理。旧项目里无法判定用途的未引用文件会保留。
3. 收到 `409 RENDER_INPUT_IN_USE`，先看[输入占用](apps/server/src/render/inputs.ts)。排队和执行中的作业会保留上传文件及生成任务，包含背景音乐。等最后一条作业结束再删除。若删除已经开始，则新提交会被拒绝。
4. [删除生成任务](apps/server/src/task-results.ts)先写[用量收据](apps/server/src/api-usage.ts)，等上传结束后依次清理远端、本机和任务记录。收到 `503 TASK_DELETE_FAILED` 时按[任务清理指南](deploy/README.md#删除生成任务和结果)用原 ID 重试。删除不退还当天生成次数。
5. [删除渲染](apps/server/src/render/routes.ts)依次清理对象存储、本地 MP4 和记录。收到 `503 RENDER_DELETE_FAILED` 时部分文件可能已删除，按[删除指南](deploy/README.md#删除渲染记录和成片)检查原存储，再用同一 ID 重试。

## 同一个项目可能保存在哪里

- **本机浏览器**使用浏览器存储保存项目，素材进入 IndexedDB。清除站点数据前先[备份工程](apps/web/src/core/project/project-backup.ts)。
- **桌面端**通过 [Electron 预加载桥接](apps/desktop/src/preload.ts) 读写[本机文件](apps/desktop/src/storage.ts)。桌面端连接账号服务后仍使用本机项目目录。
- **自托管 Web** 在登录且服务端启用存储时，使用 [服务器存储适配器](apps/web/src/core/project/server-storage.ts) 访问 [Express 存储接口](apps/server/src/storage.ts)。首次登录前已有的本机项目可由用户[主动复制](apps/web/src/core/project/upload-local.ts)。退出登录后，页面重新显示本机项目。

### 把本机项目复制到自托管账号

1. 从账号设置的[浏览器项目选择器](apps/web/src/shell/settings/UploadBrowserProjects.tsx)开始。未选中、已删除或服务器上已有的项目会跳过。点停止后，当前项目会先处理完。上传成功后[项目大厅订阅](apps/web/src/core/project/projects.ts)会收到通知，编辑页保留原位置。
2. [复制流程](apps/web/src/core/project/upload-local.ts)按[正常打开项目的规则](apps/web/src/core/project/read-project.ts)检查画布和版本。有内联版本时，独立版本文件不参与迁移。先读取有效卡片与封面引用的[本机素材](apps/web/src/core/project/media-store.ts)。缺少素材时，补回原件再重试，也可以先取消勾选该项目。
3. 点击上传后，[临时生成结果](apps/web/src/core/project/upload-temporary.ts)按项目去重，当前画布和历史版本共用同一份文件。[下载](apps/web/src/core/project/media-source.ts)需允许浏览器跨域直连 HTTPS，每个文件最多 100 MiB。链接失效时该项目会在首次写入前停下，本机原件保留。
4. [客户端](apps/web/src/core/project/server-create.ts)按服务能力选择写入方式。新[存储接口](apps/server/src/storage.ts)分别核对素材和整组画布、历史版本。同 ID 同内容可以重试，不同内容返回 409。文件完成后才保存[项目列表](apps/web/src/core/project/server-index.ts)。旧服务端和反向代理的限制见[部署说明](deploy/README.md#浏览器项目迁移)。

### 备份报错时怎么查

[工程打包](apps/web/src/core/project/project-backup.ts)会把当前画布和历史版本引用的素材一起写入文件。导出前及恢复写入前，[格式校验](apps/web/src/core/project/backup-format.ts)检查卡片、脚本、镜头、版本和素材关联。旧版或结构 JSON 依赖原文件。确实找不到文件时，导入会保留占位和已有剪辑。如果[存储读取](apps/web/src/core/project/media-store.ts)抛错，恢复会停止并清理本次新增的素材，提示出错的素材名。修复存储后可重选同一份 JSON。[回滚测试](apps/web/src/core/project/backup-restore.test.ts)覆盖历史版本读取中断和重试。

| 现象 | 从哪里查 |
| --- | --- |
| 预览能播放，完整备份却提示素材不可用 | 检查[整份素材的响应](apps/web/src/core/project/complete-file.ts)和[自托管读取](apps/web/src/core/project/server-storage.ts)。备份和迁移请求整个文件，收到 206 或带 `Content-Range` 的 200 时会拒绝片段。完整的分块传输无需 `Content-Length`。视频封面不完整时会略过封面，保留完整原片。 |
| 参考图或备注与版本不符 | [保存和恢复](apps/web/src/core/project/project.ts)按每个版本自己的卡片解析 `consistency`。检查当前画布和历史版本时应分别核对引用。 |
| 点评文字存在但图片上没有框 | [标注组件](apps/web/src/core/director/RegionNotes.tsx)核对原图的素材 ID。[备份恢复](apps/web/src/core/project/project-backup.ts)随图片转换引用。旧包没有映射时保留点评文字，避免同一张卡片换图后错标。 |
| 脚本超出容量 | [助手](apps/web/src/core/assistant/AssistantPanel.tsx)和[整部分集](apps/web/src/core/world/BookPlan.tsx)在建卡前检查[单卡长度与剩余卡位](apps/web/src/core/canvas/notes.ts)。手动修改和 [Agent 操作](apps/web/src/core/agent/edit-project.ts)也检查长度。 |
| 分镜替换后找不到镜头 | 从[撤销拆分](apps/web/src/core/storyboard/useStoryboard.tsx)、[图片替换](apps/web/src/core/generation/failed-image.ts)或[桌面入队](apps/web/src/core/generation/useEngineTasks.ts)追到[画布引用和时间线](apps/web/src/core/canvas/card-links.ts)。镜头 ID 保持不变，换成新卡片 ID。撤销时只移除所选草稿对应的镜头。 |

### 打不开或保存不了项目

| 现象 | 先查哪里 | 数据如何保留 |
| --- | --- | --- |
| 进不了项目大厅 | [列表读取与重试](apps/web/src/core/project/IndexGuard.tsx) → [索引校验](packages/shared/src/project-index.ts) | 空文件、损坏或高版本列表会阻止写入。可下载列表原件，修复后重试。原件只含目录信息，画布和素材须另外备份。 |
| 浏览器新建项目失败 | [新建入口](apps/web/src/core/project/new-project.ts) → [正文与列表写入](apps/web/src/core/project/projects.ts) → [示例与项目绑定](apps/web/src/shell/misc/examples.ts) | 先检查权限和空间。列表拒写时只清理本次新建且未被改动的正文。示例只会写入成功创建的目标项目。 |
| 直接打开项目链接时等待很久 | [路由判断](apps/web/src/shell/useProjectRoute.ts) → [编辑器下载](apps/web/src/shell/pages.tsx)和[项目读取](apps/web/src/core/project/projects.ts) | 自托管项目可边下载编辑器边读取文件。浏览器本地项目等编辑器就绪再读，避免遗漏下载期间另一页保存的修改。 |
| 编辑器迟迟没有加载完成 | [加载页](apps/web/src/shell/pages.tsx) → [返回项目列表](apps/web/src/shell/useProjectRoute.ts) | 点击「返回项目列表」可立即离开。大厅无需等待编辑器专用样式重试，仍会等待共用样式。编辑器稍后下载完成也不会在后台打开该项目。 |
| 导入结构 JSON 后提示缺少原文件 | [导出窗口](apps/web/src/core/project/ProjectBackupDialog.tsx) → [临时素材占位](apps/web/src/core/project/project-layout.ts) → [解析结构文件](apps/web/src/core/project/backup-format.ts) → [恢复时核对引用](apps/web/src/core/project/project-backup.ts) | 结构文件保留临时卡片的位置、剪点、音轨和历史引用，不带临时链接。恢复时需补回原文件。原素材仍可读取时，可选「下载完整备份」一起保存。 |
| 切换项目时按浏览器后退 | [转场取消](apps/web/src/shell/useProjectRoute.ts) → [历史导航测试](apps/web/src/shell/useProjectRoute.test.tsx) | 在转场结束前返回，旧计时器应立即取消。等待一秒，确认地址和画布仍是返回的项目。 |
| 列表正常，单个项目打不开 | [路由预读](apps/web/src/shell/useProjectRoute.ts) → [检查画布和版本记录](apps/web/src/core/project/read-project.ts) → [返回或重试](apps/web/src/shell/ProjectLoadFailure.tsx) | 在编辑器开始自动保存前停止加载，避免空画布覆盖原文件。 |
| 桌面改名后列表保存失败 | [写入队列](apps/web/src/core/project/desktop-storage.ts) → [重试提示](apps/web/src/core/project/IndexFailure.tsx) → [关闭前检查](apps/web/src/App.tsx) | 先完成当前画布的保存，再检查列表和其他项目。只改变最近访问记录时，按最后一次成功写入的列表判断，避免误报。 |
| 整部导入在中途失败 | [分集预览](apps/web/src/core/world/BookPlan.tsx) → [逐集保存](apps/web/src/core/world/episode-save.ts) → [本机写入](apps/web/src/core/project/projects.ts)或[服务器创建](apps/web/src/core/project/server-create.ts) | 本集正文和列表都写入后才继续。保留弹窗可重试剩余剧集，关闭前可复制未确认的原文。遇到列表冲突请先核对项目大厅。 |
| 自托管项目保存时断网 | [画布和历史写入](apps/web/src/core/project/server-storage.ts) → [回读测试](apps/web/src/core/project/server-confirm.test.ts) | 已带版本的写入遇到响应丢失、5xx 或缺少版本号时，客户端回读一次。只有文件完整、版本更新且字节一致才认定成功。收到 409 时停止这对文件的后续写入。 |
| 另一窗口已保存 | [浏览器保存](apps/web/src/core/project/useWorkspace.ts) · [自托管文件版本](apps/server/src/project-revisions.ts) | 同一项目发生冲突时先保留本页草稿。[列表合并](apps/web/src/core/project/merge-index.ts)处理互不冲突的目录变更。 |
| 世界观打不开或剧集列表不对 | [世界观恢复](apps/web/src/core/world/WorldRecovery.tsx) · [当前世界观的剧集](apps/web/src/core/world/WorldsPage.tsx) → [逐项读取项目](apps/web/src/core/world/world-projects.ts) | 世界观损坏时可下载原文件。剧集全部读取失败时，修复后再次选择当前世界观。部分项目不可读时，集数和演员表只取自可读项目。 |
| 改名或移入回收站后没有变化 | [大厅操作](apps/web/src/shell/lobby/LobbyDialogs.tsx) → [项目列表](apps/web/src/core/project/projects.ts) | 浏览器拒写时保留原列表、正文和版本。检查站点存储权限和剩余空间，再在原弹窗重试。过期清理失败时，也能先恢复要保留的项目。 |
| 回收站已清空但文件还在 | [桌面存储](apps/web/src/core/project/desktop-storage.ts) → [自托管存储](apps/server/src/storage.ts) | 等待列表保存成功。同一会话再次保存列表时可重试清理。换账号或项目重新出现时中止。自托管还会核对列表版本和清理资格，[清理记录](apps/server/src/project-revisions.ts)在服务重启或超出容量时可能丢失，这种情况下文件会保留。共享素材保留。 |
| 远程工具找不到项目 | [远程项目接口](apps/server/src/projects-api.ts) → [按账号分隔的存储](apps/server/src/storage.ts) | 先核对个人令牌所属账号和回收站。远程工具只能读取服务器里的项目。 |

## 从本机导出到访客播放

```mermaid
flowchart LR
    Author["作者"] -->|登录后上传或撤回| App["Express"]
    Viewer["访客"] -->|持链接播放| App
    App --> API["FastAPI"]
    API -->|读写分享记录| DB["数据库"]
    API -->|存取媒体| Bucket["私有对象存储"]
```

1. [导出对话框](apps/web/src/core/film/ExportDialog.tsx)在浏览器完成编码。展开[分享面板](apps/web/src/core/film/ShareFilm.tsx)时先读[分享策略](apps/web/src/core/film/sharing-policy.ts)。站点暂停分享时先显示暂停提示。启用时，`max_film_bytes` 决定成片上限，`max_days` 限定新链接的最长有效期，用户可指定更短的天数。点击上传后才发送成片和所选图片。上传期间即使收起分享面板，当前对话框也会暂时禁用重新导出，仍可下载。关闭对话框不会取消已提交的请求，成功后可到[我的成片分享](apps/web/src/shell/settings/FilmShares.tsx)找回链接。
2. [Express 代理](apps/server/src/share-proxy.ts)把上传流交给账号服务。[分享记录](apps/api/src/frameout_api/shares.py)保存到期时间和私有文件位置。[自托管说明](deploy/README.md#成片分享)列出全站暂停、最长天数和反向代理设置。[成片大小配置](deploy/README.md#限制新分享的-mp4-大小) `FRAMEOUT_FILM_SHARE_MAX_MIB` 只限制新分享的 MP4，范围为 1 至 250 MiB，留空为 250 MiB。每张附图仍限 2 MiB，整个表单仍限 300 MiB。
3. 访客打开 `/s/{token}` 时，先看[播放页](apps/api/src/frameout_api/share_page.py)。拖动播放进度时会请求 `/s/{token}/0`。每次请求都由[分享路由](apps/api/src/frameout_api/share_routes.py)重新判断可见性，再从[私有存储](apps/api/src/frameout_api/video_store.py)读取所需字节。撤回、过期或暂停后，新请求返回 404。仅到期不会清除文件，作者可撤回清理。
4. 撤回后链接已失效，但私有文件仍在时，沿[撤回记录](apps/api/src/frameout_api/shares.py)查看每个文件的清理进度。管理员可用[清理命令](apps/api/src/frameout_api/share_cleanup.py)先统计待处理数，再按[操作说明](deploy/README.md#重试撤回后的文件清理)重试。批量重试只处理已撤回且原存储位置匹配的记录，跳过缺少位置标识的旧记录。

## 排查桌面生成任务

桌面端同时开启令牌 API 时，`/api/tasks` 只列出本机任务，`/api/v1/tasks` 按调用方隔离。对照[混合运行测试](apps/server/src/engine/isolation.test.ts)检查事件流、结果读取和恢复时的付款来源。

先用 [引擎路由](apps/server/src/engine/routes.ts) 和 [任务执行器](apps/server/src/engine/engine.ts) 区分本地排队、供应商执行中和结果待接收。再看 [页面如何接收快照和增量事件](apps/web/src/core/generation/useEngineTasks.ts)。

例如，关掉窗口后再打开，宫格任务已经完成，但分镜仍为空。先看任务 ID、项目 ID 和母图卡片 ID 能否对应，再看原分镜有没有被修改。已改动的分镜会保留，母图可以手动切分。遇到提交结果不确定的情况，[队列核对逻辑](apps/web/src/core/generation/grid-queue.ts) 只读取本机任务。重新发起生成前请先核对供应商记录。

## 排查团队重复创建或名额不足

[新建表单](apps/web/src/core/team/TeamsPage.tsx)提交期间会阻止重复操作。响应丢失后只刷新列表。保留同一表单，手动以原名称重试时会复用 `request_id`。[团队接口](apps/api/src/frameout_api/team_routes.py)在[创建事务](apps/api/src/frameout_api/team_creation.py)内按账号查找同号记录，匹配到原请求就返回已建团队。只有新请求才检查限额。同一编号改名会收到 `TEAM_REQUEST_CHANGED`。

[创建配额](deploy/README.md#限制每个账号可创建的团队数)按创建者统计，受邀加入不计。收到 `TEAM_CREATION_LIMIT` 时核对 `FRAMEOUT_TEAM_CREATION_LIMIT`，留空不限，0 暂停新建。邀请成员时检查的是[每个团队的人数](deploy/README.md#限制每个团队的人数)。旧客户端省略请求编号仍受配额约束，重试前须核对列表。

## 追踪一次团队邀请

1. [团队页](apps/web/src/core/team/TeamsPage.tsx)按当前登录会话加载[团队列表和详情](apps/web/src/core/team/teams.ts)。新建项目弹窗共用这份列表。列表读取失败时可重试，个人项目仍可创建。
2. 创建者发出邀请时，[账号服务](apps/api/src/frameout_api/teams.py)在数据库事务中核对[人数上限](deploy/README.md#限制每个团队的人数)。符合域名规则的待注册邀请和有效邮件邀请都会预留名额。过期邮件仍可在面板查看，重发需要空位。启用 [SMTP](deploy/README.md#发送团队邀请邮件) 后，事务提交才[发送邮件](apps/api/src/frameout_api/invite_mail.py)。若投递失败，面板会重新读取记录，创建者可以取消或手动重发。新版面板提交时携带邀请版本，账号服务在锁定团队后核对版本。如果另一页面已经重发或取消，返回 `409 INVITE_CHANGED`，面板刷新后由创建者再次决定。
3. 收件人打开 `#/join/{token}`，登录后通过 [Express 账号代理](apps/server/src/account.ts)向 `/teams/invitations/preview` 请求团队名和截止时间。只有受邀邮箱的登录会话可以预览。点击确认后，`/teams/invitations/accept` 再次验证链接和名额，成功后删除邀请。未启用邮件时，新邀请走[注册入组流程](apps/api/src/frameout_api/main.py)，已注册账号可直接加入。
4. 若返回 `INVITE_DOMAIN_BLOCKED`，核对[受邀邮箱规则](apps/api/src/frameout_api/invite_domains.py)与[域名配置](deploy/README.md#限制团队受邀邮箱域名) `FRAMEOUT_TEAM_INVITE_DOMAINS`。留空不限制，子域名须单独列出。原有成员不变，受限的旧邀请可取消且暂停占用名额。

成员离队后重新加入会生成新的[入队标识](apps/api/src/frameout_api/team_assignments.py)。收到 `409 MEMBERSHIP_CHANGED` 时，刷新[成员管理](apps/web/src/core/team/TeamsPage.tsx)或[钱包](apps/web/src/core/team/TeamWallet.tsx)，核对新成员后再操作。[剧集草稿](apps/web/src/core/team/useSeriesDrafts.ts)里的旧授权须移除并重新选择。旧客户端省略标识时无法提供这项保护。

## 追踪一次团队交付

1. 团队创建者在[剧集权限](apps/web/src/core/team/SeriesAccess.tsx)设置查看、剪辑和交付权限。服务端一起读取修订号和授权。若保存时返回 `SERIES_CHANGED`，页面列出差异，保留草稿后需要再次点击保存。离开团队或刷新浏览器会清空草稿。
2. 剪辑或创建者分配镜头，负责人选择自己画布中的视频。[站点策略](apps/web/src/core/team/delivery-policy.ts)来自 `GET /api/account/teams/{team_id}/delivery-policy`。可在[自托管配置](deploy/README.md#控制团队镜头交付)暂停新交付或调整限额。服务端按真实文件大小和申报时长检查，文件存储完成后再次核对成员资格、分工和修订号。
3. [通知中心](apps/web/src/core/team/TeamInbox.tsx)传递分集、镜头、版本和时间点。通知目标缺失时需手动选择，历史版只读。负责人离队后交付和审片记录保留，重新加入仍需重新分工。
4. [团队工作区](apps/web/src/core/team/TeamWorkspace.tsx)按交付版本在内存暂存未发送的意见。切到成员管理或通知中心会释放视频，回到同一版本时[审片播放器](apps/web/src/core/team/EpisodeReview.tsx)恢复文字、有效的提及和时间点。通过通知打开时优先定位到通知位置。发送期间暂时禁用标签切换，成功后清空该条草稿。切换团队或账号、刷新页面都会清空草稿。
5. 团队资产库单独保存可复用的角色、场景等。发布和权限变更按团队串行写入，图片传输不占用团队写锁。遇到旧库同号记录时，服务端按版号和记录 ID 降序排列，[历史列表](apps/web/src/core/team/version-history.ts)保留每一条。项目只记版号，因此对比时只能切换到版号唯一的版本。

## 团队素材如何存进个人世界观

1. [存入世界观](apps/web/src/core/world/SaveToWorld.tsx)先读取本机可用目标。跨设备导入的项目可能只保留原来的世界观 ID。目标缺失时须另选或新建，另存不会改变原项目的演员表。
2. [团队素材引入](apps/web/src/core/team/team-import.ts)先下载图片，提交前再核对团队、素材和版本。若下载期间已解除关联，会保留个人副本的图片。并发引入同一团队素材时沿用先保存成功的副本。
3. [世界观编辑队列](apps/web/src/core/world/world-library.ts)从[最后确认的文件](apps/web/src/core/world/world-file.ts)开始修改。替换或删除图片时，先保存，再由[图片回收逻辑](apps/web/src/core/world/world-media.ts)检查其他引用。[存储桥](apps/web/src/core/project/desktop-storage.ts)无法确认写入结果时保留新旧图片。
4. 自托管 Web 由[客户端](apps/web/src/core/project/server-storage.ts)带上世界观库的版本号。[服务端](apps/server/src/storage.ts)在同一账号的写入队列里核对版本。收到冲突或无法确认写入结果时，旧窗口停止继续保存。先复制未保存的文字，再刷新核对。详见[自托管恢复步骤](deploy/README.md#恢复个人世界观)。

## 从预估费用查到账号扣款

以一张原价 0.60 元的图片为例。计价倍率为 1.5 时，使用账号余额应显示 0.90 元，使用个人 Key 仍显示 0.60 元。

1. 检查[站点倍率配置](deploy/README.md#设置账号计价倍率)。[启动解析](apps/server/src/markup.ts)与[部署预检](tools/check-cloud.mts)复用同一规则。模型网关地址另由[网关解析](packages/shared/src/manifest/catalog.ts)检查。
2. [账号服务代理](apps/server/src/account.ts)和[企业登录](apps/server/src/oidc.ts)返回实际计费站点的倍率，桌面代理透传。[账号页面](apps/web/src/shell/settings/AccountSection.tsx)可刷新余额与倍率。取不到倍率时，[工作台报价](apps/web/src/core/generation/pricing.ts)返回未知，有上限的批次会暂停。
3. [批次预检](apps/web/src/core/generation/batch-check.ts)会把手动参考图和[自动选中的角色图](apps/web/src/core/generation/batch-cast.ts)一起计价。每次调用分别[向上取整到分](packages/shared/src/account-price.ts)后再合计。历史素材缺少当时的付款来源与倍率，仍按供应商原价估算。
4. 提交前后检查[工作流付款确认](apps/web/src/core/generation/template-billing.ts)、[桌面任务](apps/server/src/engine/task.ts)和[模型请求](packages/shared/src/ai-client.ts)中的 `quotedMarkup`。云端按实际参数重新计算，倍率不符会在[冻结余额](apps/api/src/frameout_api/wallet.py)前拒绝。旧版没有发送倍率的任务仍按执行时定价。已提交视频的轮询不受倍率变化影响。
5. 配音使用单独的[逐句报价](packages/shared/src/voice.ts)与[配音冻结和结算](apps/server/src/voice-billing.ts)。排查试听费用时核对音色、计费字符数和前端报出的分数。

## 企业接入与 Agent

| 入口 | 身份与数据范围 | 实现 |
| --- | --- | --- |
| 邮箱密码注册 | [关闭注册](deploy/README.md#关闭邮箱密码注册可选)可独立于企业登录。只关闭此入口时，企业首次登录仍可创建账号 | [登录表单](apps/web/src/shell/settings/AccountSection.tsx) → [站点策略](apps/api/src/frameout_api/oidc.py) → [注册校验](apps/api/src/frameout_api/main.py) |
| Web 企业登录 | 登录回调由站点接收，账号服务完成身份绑定 | [Express 回调](apps/server/src/oidc.ts) → [FastAPI OIDC](apps/api/src/frameout_api/oidc.py) |
| 企业登录暂停自动开户 | [开户策略](deploy/README.md#暂停企业登录自动创建账号)由 `FRAMEOUT_OIDC_DISABLE_PROVISIONING` 控制。设为 1 后已绑定用户仍可登录，已验证邮箱仍可关联已有账号。新账号会收到 `OIDC_PROVISIONING_DISABLED`，邀请保留 | [账号关联](apps/api/src/frameout_api/store.py) → [回调提示](apps/web/src/shell/settings/account.ts) → [邀请页](apps/web/src/core/team/JoinInvitation.tsx) |
| 个人令牌 | 自助和代发共用数量与有效期限制。通过 `issue-once` 代发的令牌可[按请求编号核对和撤销](deploy/README.md#按请求编号代发与核对)。SQLite 升级前请先读[编号迁移说明](deploy/README.md#企业后台代发个人令牌) | [个人令牌](apps/api/src/frameout_api/api_tokens.py) · [代发与撤销](apps/api/src/frameout_api/enterprise_tokens.py) |
| 桌面 Agent | 操作桌面应用当前打开的工程 | [本机插件](apps/mcp/src/index.ts) → [Agent 通道](apps/server/src/agent/bridge.ts) → [接收命令](apps/web/src/core/agent/agent-bridge.ts) → [当前项目](apps/web/src/core/agent/useAgentCommands.ts) → [按需加载的命令](apps/web/src/core/agent/project-commands.ts) |
| 远程 MCP | 个人令牌所属账号在服务器上的项目和任务 | [请求鉴权](apps/server/src/mcp.ts) → [HTTP 工具](apps/mcp/src/http.ts) → [引擎 API](apps/server/src/public-api.ts) |

[Express 的路由注册](apps/server/src/app.ts) 决定当前运行模式有哪些可用入口。排查部署配置时，对照 [Compose](compose.yaml)、[配置示例](deploy/.env.example) 和 [预检脚本](tools/check-cloud.mts)。[引擎令牌](apps/server/src/engine-config.ts)按调用方归集，同一名字可以轮换多枚令牌，同一枚不能分给多个名字。邮件邀请的主机和端口分开配置。两项都由[集成预检](tools/cloud-integrations.mts)核对，预检还检查 S3 桶名中的空白、区域格式和端点主机名。`pnpm cloud:check` 只检查配置，不启动服务。

### 生成请求返回 429

在[图片和视频接口](apps/server/src/public-api.ts)查看 [429 错误码](apps/server/src/openapi-responses.ts)。[用量核算](apps/server/src/api-usage.ts)先检查调用方的每日次数和并发，再检查[引擎总上限](deploy/README.md#限制引擎-api-未完成任务总数)。

- `DAILY_LIMIT_EXCEEDED` 和 `CONCURRENCY_LIMIT_EXCEEDED` 对应调用方限额，可用原令牌查询 `GET /api/v1/usage`。
- `API_CAPACITY_EXCEEDED` 表示同一引擎进程的所有 API 调用方已用完共享名额，或管理员暂停了新提交。检查 `FRAMEOUT_API_MAX_ACTIVE`。留空不限，0 暂停，正整数限制排队和执行中的生成任务总数。等待已有任务结束或管理员恢复受理后再提交。这次拒绝不消耗每日次数。

### 引擎上传返回 413

先查 `GET /api/v1/openapi.json` 中的 `paths["/files"].post.requestBody["x-max-bytes"]`，再核对[站点设置](deploy/README.md#限制引擎-api-单文件上传大小)。`FRAMEOUT_API_FILE_LIMIT_MB` 仅限制 `POST /api/v1/files`，范围为 1 至 500 MiB，留空为 500 MiB。项目素材、成片分享与本机 Agent 各有自己的限制。

[引擎鉴权](apps/server/src/public-api.ts)通过后，[上传入口](apps/server/src/render/routes.ts)检查声明长度和实际读取的字节数，压缩请求还要核对解压后的大小。恰好达到上限可以保存。收到 `BODY_TOO_LARGE` 时，缩小文件后再传。如果 17 MiB 的素材也被拒绝且应用限额足够，核对[随附代理配置](deploy/Caddyfile)和[更新步骤](deploy/README.md#升级-caddy-上传配置)。旧配置会套用普通请求的 16 MiB 上限。新版对引擎文件、项目素材和工作台二进制存储写入分别设置 500、100 和 110 MiB 上限。其他反向代理也要逐层核对。

## 用测试跟一遍

在仓库根目录安装依赖后，选一条与改动相关的路径。账号测试还需要 uv。

改动文件路径或标题后，运行 `pnpm check:map`。它会核对本页的本地链接、标题锚点和下方 Vitest、pytest 示例中的测试文件路径，报告问题所在行。`pnpm check` 已包含这项检查。校验过程只读本地文件，不执行示例或访问 DeepWiki。

```bash
pnpm --filter @frameout/web exec vitest run src/shell/lobby/Lobby.test.tsx
pnpm --filter @frameout/web exec vitest run src/core/storyboard/shot-grid.test.tsx src/core/generation/grid-queue.test.tsx
pnpm --filter @frameout/server exec vitest run src/mcp.test.ts src/cloud-plan.test.ts
(cd apps/api && uv run pytest -q tests/test_oidc.py tests/test_oidc_policy.py tests/test_token_expiry.py)
```

排查分享或项目文件时，可以联跑同一条路径的前后端测试。以下命令使用本地测试数据。

```bash
pnpm --filter @frameout/web exec vitest run src/core/film/ShareFilm.test.tsx src/shell/settings/FilmShares.test.tsx
pnpm --filter @frameout/server exec vitest run src/share-proxy.test.ts src/project-storage-errors.test.ts
(cd apps/api && uv run pytest -q tests/test_shares.py)
pnpm --filter @frameout/web exec vitest run src/App.index-open.test.tsx src/core/project/index-open.test.ts src/core/project/browser-saves.test.ts
```

邀请流程可以在本地联跑以下测试。邮件测试使用本机回环收件器和内存替身。

```bash
pnpm --filter @frameout/web exec vitest run src/core/team/TeamsPage.test.tsx src/core/team/TeamInvitations.test.tsx src/core/team/JoinInvitation.test.tsx
(cd apps/api && uv run pytest -q tests/test_invite_mail.py tests/test_invite_preview.py tests/test_invite_changes.py tests/test_team_seats.py)
```

排查团队授权、交付、审片和资产版本时，以下命令使用临时数据库、测试账号和本地媒体。

```bash
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/team/SeriesRecovery.test.tsx src/core/team/UnassignedShot.test.tsx src/core/team/EpisodeDelivery.test.tsx src/core/team/EpisodeReview.test.tsx src/core/team/TeamHistory.test.tsx
pnpm --filter @frameout/server exec vitest run src/team-media.test.ts
(cd apps/api && uv run pytest -q tests/test_series_creation.py tests/test_series_revoke.py tests/test_delivery_policy.py tests/test_team_episodes.py tests/test_library_order.py)
```

本地核对世界观、团队钱包、模型报价和任务提交时，可以运行以下测试。计费与生成均使用测试替身。

```bash
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/world/world-storage.test.ts src/core/world/SaveToWorld.test.tsx src/core/team/team-import.test.ts src/core/world/world-media.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/world/world-server.test.ts src/core/world/WorldsPage.test.tsx src/core/world/WorldEpisodes.test.tsx src/core/team/TeamWallet.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/project-revisions.test.ts src/storage.test.ts
pnpm --filter @frameout/shared exec vitest run src/account-price.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/generation/account-pricing.test.ts src/core/generation/quoted-rate.test.ts src/core/generation/useWorkflow.test.tsx src/core/world/sheet-ai.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/account-pricing.test.ts src/account-price.test.ts src/account.test.ts src/engine/routes.test.ts src/voice-billing.test.ts src/markup.test.ts
```

本机迁移、备份还原、脚本录入、分镜替换及企业签发的回归测试可分别运行。测试使用临时文件、模拟生成结果和本地数据库。

```bash
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/shell/settings/UploadBrowserProjects.test.tsx src/core/project/upload-local.test.ts src/core/project/server-create.test.ts src/core/project/server-confirm.test.ts src/core/project/index-saves.test.ts
pnpm --filter @frameout/server exec vitest run src/storage-create.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/project-backup.test.ts src/core/project/backup-export.test.ts src/core/project/backup-restore.test.ts src/core/assistant/AssistantPanel.test.tsx src/core/canvas/useNotes.test.ts src/core/canvas/notes.test.ts src/core/agent/edit-project.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/storyboard/draft-cuts.test.tsx src/core/storyboard/model-comparison.test.tsx src/core/generation/useGeneration.flow.test.tsx src/core/generation/useWorkflow.failed.test.tsx
(cd apps/api && uv run pytest -q tests/test_enterprise_issues.py)
```

排查版本恢复、临时素材、浏览器取帧和桌面命令时，可以直接运行对应的测试。最后一组检查引擎令牌归属、注册开关和 SMTP 配置，不访问邮件服务器。

```bash
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/useWorkspace.test.tsx src/core/project/backup-critique.test.tsx src/core/project/upload-temporary.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/film-plan.test.ts src/core/film/timeline-media.test.ts src/core/film/timeline-lifetime.test.tsx src/core/film/export-fallback.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/agent/useAgentCommands.test.ts src/core/agent/media-view.test.ts src/core/agent/video-check.test.ts
pnpm --filter @frameout/server exec vitest run src/engine-config.test.ts src/smtp-host.test.ts src/registration.test.ts
```

排查快捷键冲突、分镜草稿、裁剪选区和邀请页登录入口时，可单独运行以下测试。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/canvas/useCanvas.test.tsx src/core/film/FilmTimeline.test.tsx src/core/storyboard/shot-directions.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/canvas/TrimDialog.test.tsx src/shell/settings/SignIn.test.tsx
```

排查分集保存、退出警告、语音识别和导出时，可用本机数据重现。语音代理测试用回环服务器模拟供应商。实际出片的测试需要 FFmpeg 和 ffprobe。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/desktop-index.test.tsx src/core/world/BookPlan.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/SpeechReview.test.tsx src/core/film/postproduction.test.ts
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/transcribe.test.ts src/render/project.test.ts src/render/cut-frames.test.ts
```

核对创建团队时的重试和配额，可分别检查表单、配置和数据库事务。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/team/TeamCreation.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/team-creation-limit.test.ts
(cd apps/api && uv run pytest -q tests/test_team_creation.py tests/test_team_creation_limit.py)
```

核对创建失败、声音交付和精剪同步时，以下测试会模拟存储拒写、录音授权和远程编辑器。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/App.project-create.test.tsx src/App.project-load.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/SubtitleExchange.test.tsx src/core/film/subtitle-import.test.tsx src/core/film/delivery-lifetime.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/fine-cut/FineCut.test.tsx src/core/fine-cut/fine-cut.test.ts
```

验证重启、成片清理和暂停企业开户时，使用临时目录、模拟对象存储和本地身份提供方测试数据。

```sh
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/render/recovery.test.ts src/render/restore-order.test.ts src/render/remove.test.ts src/object-store.test.ts
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/oidc-provisioning.test.ts src/oidc.test.ts
(cd apps/api && uv run pytest -q tests/test_oidc_provisioning.py)
```

检查项目清理、渲染输入、剪辑交付和团队授权时，以下命令使用本机文件与模拟请求。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/shell/lobby/trash-write.test.tsx src/core/project/trash-retry.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/handoff-language.test.tsx src/core/team/TeamMembership.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/render/inputs.test.ts src/task-results.test.ts src/engine/isolation.test.ts
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/invite-domains.test.ts src/storage-create.test.ts
(cd apps/api && uv run pytest -q tests/test_membership.py tests/test_invite_domains.py)
```

验证项目直达链接、浏览器返回、旁白写入失败与引擎上传限额时，可按下面三条路径分别复现。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/App.startup.test.tsx src/shell/useProjectRoute.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/narration-save.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/api-file-limit.test.ts
```

以下命令分别验证加载失败后返回、结构导出与恢复、入口代理限制和成片分享。分享测试使用模拟对象存储。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/App.editor-loading.test.tsx src/shell/pages.test.tsx
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/ProjectBackupDialog.test.tsx
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/caddy-limits.test.ts src/share-limit.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/ShareFilm.test.tsx
(cd apps/api && uv run pytest -q tests/test_share_size.py)
```

以下命令分别验证备份与迁移的完整性、上传中的操作和撤回后的文件清理。清理测试只操作临时数据库与本机模拟对象存储。

```sh
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/backup-export.test.ts src/core/project/upload-temporary.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/film/ExportDialog.test.tsx
(cd apps/api && uv run pytest -q tests/test_share_cleanup.py)
```

以下命令分别检查引擎共享限额、结构 JSON 恢复重试和团队审片草稿。生成请求使用模拟服务商。

```sh
pnpm --filter @frameout/server exec vitest run --maxWorkers=2 src/api-usage.test.ts src/engine-config.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/project/backup-restore.test.ts src/core/project/project-backup.test.ts
pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/core/team/EpisodeReview.test.tsx src/core/team/TeamsPage.test.tsx
```

提交前按[贡献指南](CONTRIBUTING.md)运行 `pnpm check`。
