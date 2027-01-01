# 帧外公网部署

这个部署包一条命令拉起整套服务：`app`（Vite 构建产物 + Express）、`api`（FastAPI 账号后端，只在内网被 `app` 调用，不对外暴露端口）、`db`（Postgres，数据在 `db_data` 卷）和 Caddy。Caddy 提供域名、HTTPS 和反向代理；浏览器通过同一个域名访问页面与 `/api/ai`。它可以部署在国内云厂商的香港节点，也可以部署在已满足备案要求的大陆节点。

目前没有配置真实服务器或域名，也没有公网部署。本机已验证镜像构建和 app、api、db 的启动；证书签发和真实身份提供方登录还未验证。

## 部署前

1. 准备一台有公网地址的 Linux 服务器，安装 Docker Engine 和 Docker Compose v2。不要在已有业务占用的 80/443 端口上直接启动此配置。
2. 准备自己的域名，将选定主机名的 A 记录指向服务器公网 IPv4。只有服务器可正常接收 IPv6 时才设置 AAAA 记录。
3. 服务器安全组和系统防火墙允许入站 TCP 80、443。SSH 只供维护使用；此配置不会向公网发布应用的 8000 端口。
4. 域名解析到大陆服务器时，先完成接入云厂商要求的 ICP 备案。香港节点不需要 ICP 备案。具体要求见[腾讯云官方说明](https://cloud.tencent.com/document/faq/243/19630)。是否需要备案取决于服务器地区，不能通过换端口解决。

域名和 HTTPS 解决公开访问入口问题，但不能保证微信立即允许访问。发布后仍需用微信在移动网络中打开实际域名验证；如果微信给出域名风险拦截提示，应按页面指引核查和申诉。

## 服务器上构建并启动

将源码放到服务器上的一个独立目录，例如 `/opt/frameout`，然后在项目根目录运行：

```bash
cp deploy/.env.example deploy/.env
```

编辑 `deploy/.env`：

- `FRAMEOUT_DOMAIN`：只填主机名，例如 `studio.your-domain.com`，不要带 `https://`、端口或路径。
- `FRAMEOUT_INTERNAL_TOKEN`、`FRAMEOUT_DB_PASSWORD`：各用 `openssl rand -hex 32` 生成一个。
- 不要放 API Key。

### 只检查配置

在已安装 Node.js 22.18+、pnpm 和 Docker Compose v2 的开发机上执行 `pnpm cloud:check`。也可传入独立文件，例如 `pnpm cloud:check /private/path/studio.env`。它只读取 Compose 渲染的配置，不启动容器、不连接数据库、不申请证书。和实际启动一样，当前 shell 的同名环境变量会覆盖文件中的值。预检核对域名、两组独立的 64 位十六进制凭据、内网连接、端口、启动顺序和数据卷。保留已有部署的数据库密码，更改环境文件不会自动重置旧卷内的密码。

预检也会检查可选服务。未启用时保留示例文件的默认值。只填写部分配置会提示需要补齐或清空的变量，不会回显变量值。

- 企业登录需要完整的 HTTPS 签发方地址、客户端 ID 和密钥。企业代发还需要独立的运维令牌。
- 邮件邀请需提供主机和发件邮箱，用户名与密码成对填写。检查范围包括端口、TLS 模式和邀请有效天数。即使未启用邮件，预检也会检查团队受邀邮箱的域名规则。
- 启用对象存储时，两端应使用相同的桶、区域和访问配置。桶名不能含空白字符。`FRAMEOUT_S3_REGION` 可填 1 至 63 个英文字母、数字或连字符，不能全为数字，首尾不能是连字符。自定义 HTTPS 端点支持内网主机名、IP、端口和路径，主机名请用连字符替代下划线。使用实例角色时将两项密钥都留空。
- 企业模型网关可在 `deploy/.env` 中按服务商配置，例如 `FRAMEOUT_ARK_BASE_URL=https://gateway.example.com/ark/v3`。留空使用官方地址。预检与服务启动都接受完整的 HTTP 或 HTTPS 地址（含内网地址和路径前缀），禁止携带账号、密码、查询参数或片段。预检不会连接网关。
- 引擎令牌、调用限额和单文件上传上限使用与服务启动时相同的格式检查。

预检通过只表示本地配置符合上述要求。请在获准的测试环境另行验证登录回调、邮件投递、存储权限和服务可达性。

账号服务将 PostgreSQL 会话固定为 UTC，保证登录和邀请有效期按统一时区计算。如果已有数据库曾在其他时区写入无时区时间列，先核对历史记录。连接设置不会自动转换旧数据。

### 让 Web 和桌面端使用同一套账号

- Web 版由同一域名提供页面和 `/api/account`，通过 Compose 内部网络访问 FastAPI。无需在前端写入后端地址或密钥。
- 桌面安装包可用 `FRAMEOUT_DESKTOP_CLOUD_URL=https://studio.your-domain.com pnpm build:desktop` 指定默认账号站点。只填公开的 HTTPS 站点地址，禁止携带账号、路径、查询参数或片段。不要将服务端环境文件放入安装包。
- 运行时的 `FRAMEOUT_CLOUD_URL` 优先于安装包内的地址。例如 `FRAMEOUT_CLOUD_URL=http://127.0.0.1:8100 pnpm desktop` 可连接本机的 `pnpm cloud:local`，明文 HTTP 仅允许回环地址。设置为空字符串可停用默认地址。开发用的独立 Web 服务也可在 `pnpm dev:server` 时指定这个变量。

### 启动服务

确认目标服务器与域名后，在服务器上运行：

```bash
docker compose --env-file deploy/.env config --quiet
docker compose --env-file deploy/.env up -d --build
docker compose --env-file deploy/.env ps
docker compose --env-file deploy/.env logs --tail=100 caddy app api
```

域名解析和 80/443 入站正确后，Caddy 会申请证书并自动续期。证书保存在 `caddy_data` 卷，账号数据在 `db_data` 卷，未启用对象存储时团队图片在 `media` 卷；日常停止或更新不要使用 `down -v` 删除这些卷。

镜像构建需要访问 Node、Python 基础镜像仓库与 npm、PyPI 包索引。如果服务器无法访问这些源，可以在能联网的机器构建同架构镜像，再传到服务器；不要直接使用来源不明的镜像代理。

## 浏览器项目迁移

反向代理需保留 `GET /api/storage` 返回的 `X-Frameout-Create: 1` 响应头，并转发 `POST /api/storage/:key/create` 及查询参数。单次请求最多 110 MiB，画布和版本文件合计受此限制。同一账号下，文件已存在且内容相同可以重试，内容不同会停止上传。项目列表在文件上传后另行保存。

带有临时生成结果的项目会在用户点击上传后，从浏览器直接读取供应商文件。该地址需要支持 HTTPS、跨域读取和正确的媒体类型，不能重定向。每个文件最多 100 MiB，单次读取超时为 90 秒。临时链接过期、文件过大或跨域受限时，该项目不会开始写入。可先取消勾选受影响的项目，或重新导入本机素材再上传。中断后重试时，原链接仍需有效且文件内容一致。

旧服务端或代理丢失该响应头时，客户端会先读取并比对已有文件。旧服务端可能无法阻止其他设备在比对后写入。升级前请避免多个设备同时向同一账号迁移项目。

## 团队设定图对象存储

在生产环境准备一个私有 S3 兼容桶。引擎结果和团队设定图共用 `FRAMEOUT_S3_*` 配置。团队图片保存在 `<前缀>team-media/<SHA-256>`，相同内容只存一份，数据库记录哪些团队有权使用这张图。

1. 设置 `FRAMEOUT_S3_BUCKET`、`FRAMEOUT_S3_REGION`。自定义 S3 服务还需填写客户端和后端都能访问的 HTTPS 地址 `FRAMEOUT_S3_ENDPOINT`。默认路径形式为 `端点/桶/对象`，需要虚拟主机形式时设 `FRAMEOUT_S3_PATH_STYLE=0`。可选 `FRAMEOUT_S3_PREFIX` 默认为 `frameout/`，自定义目录前缀以 `/` 结尾。
2. 通过实例角色或在部署环境注入 `FRAMEOUT_S3_ACCESS_KEY_ID`、`FRAMEOUT_S3_SECRET_ACCESS_KEY` 提供访问权限。团队图片需能 HEAD、读取和写入对象，允许在该前缀下列举对象，以便不存在的对象返回 404。存储服务需支持 `If-None-Match: *` 条件写入。启用引擎 API 时还需保留引擎结果的原有权限。
3. 为桶配置 CORS，允许工作台来源发起无凭据的 GET。桌面工作台使用动态回环端口，如需支持这些来源，可为无凭据 GET 设置 `AllowedOrigins: ["*"]`。保持桶私有，不开放匿名读写。重新构建并启动 `app` 和 `api`。
4. 由能发布的成员发布一张图，另一位成员打开团队资产库。网络面板应显示 `/api/account/teams/{team}/media/{hash}/access` 鉴权后从存储下载。签名 GET 有效 10 分钟，不要分享或记录完整地址。移除成员后无法再申请地址，已签发地址在到期前仍然有效。

浏览器通过 Cache Storage、桌面端通过本机存储，按成员、团队和校验值缓存已校验的图片。再次读取时仍先向服务端验证成员资格，缓存命中可省去图片下载。清理浏览器站点数据会清除浏览器缓存。

留空 `FRAMEOUT_S3_BUCKET` 继续使用 `media` 卷。启用对象存储时保留旧卷，历史设定图在第一次访问时校验并迁移，旧文件保留。新图只写入对象存储，存储异常时返回错误。备份时请同时保留数据库、桶及尚未迁移完的旧卷。要切回纯本机模式，先将桶中团队图片按哈希文件名恢复至 `FRAMEOUT_MEDIA_DIR`。

## 成片分享

登录帧外账号，在导出完成后展开「分享成片」，填写标题和简介，按需勾选分镜图和角色图。点击「上传并生成链接」才会上传。持有链接的人可在浏览器或微信中直接播放，无需登录。链接可以转发，请只发给受邀观众。作者可在「帧外账号 → 我的成片分享」复制或撤回链接。

- 需要账号服务、私有 S3 桶和公开可达的 HTTPS 站点。Compose 用 `FRAMEOUT_DOMAIN` 设置 API 的 `FRAMEOUT_PUBLIC_URL`，独立运行时请填完整站点地址（例如 `https://film.example.com`）。沿用上文的 S3 设置，并为 `FRAMEOUT_S3_PREFIX` 下的 `shares/` 目录授权读、写、删除。
- 每条分享包含一个 MP4（最大 250 MiB），最多 12 张分镜和 8 张角色图（每张最大 2 MiB）。`POST /api/account/shares` 的整个表单上限为 300 MiB。额外反向代理也应允许该大小和足够的上传时间。临时文件用 API 的 `TMPDIR`，请按并发上传数留足磁盘空间。
- 反向代理需将 `/s/` 转发给应用，透传 Range、HEAD 和 206 响应，禁用缓存，并避免把链接写入访问日志或分析系统。播放页只依赖本站，视频和图片每次请求均检查撤回状态。撤回后新请求返回 404，后台尝试删除对应的私有文件。清理失败可按下方步骤重试。已下载、正在传输或已缓冲的内容无法收回。
- 验收时从未登录的手机打开链接、播放并拖动进度条。撤回后刷新播放页，应显示链接无效，原视频地址的新分段请求也应被拒绝。

### 重试撤回后的文件清理

升级全部 `api` 实例后，新建分享会保存存储位置标识和各文件的清理进度。账号服务启动时为 `film_shares` 增加两个可空字段 `storage_id` 和 `remaining_parts`。撤回会先让链接失效。若后台在删除前中断，或只删掉部分文件，管理员可以在恢复原存储配置后重试。仅过期、站点暂停和仍在使用的分享都不会被该命令删除。

先在项目根目录查看待处理数。默认只读数据库，不创建表、不迁移数据，也不连接对象存储。

```bash
docker compose --env-file deploy/.env exec -T api python -m frameout_api.share_cleanup
```

确认当前账号服务连接原数据库及原存储后，显式添加 `--apply` 执行删除。该操作会向对象存储发送真实删除请求。每次默认最多选取 25 条分享，可用 `--limit` 调整。建议一次只运行一个清理进程。

```bash
docker compose --env-file deploy/.env exec -T api python -m frameout_api.share_cleanup --apply --limit 25
```

- `pending` 为当前所有存储位置尚未完成清理的已撤回分享数。执行时只处理端点、区域、桶和前缀与上传时一致的记录，只重试未确认删除的文件。轮换密钥不影响匹配。
- `attempted` 为本次选中的分享数。执行后仍有待处理记录会返回退出码 1，请检查批次上限、存储配置及删除权限。配置或数据库检查失败返回 2。已启用版本控制的存储桶仍须通过桶策略管理历史版本。
- `legacy` 为升级前创建且已撤回的分享数，无法据此判断文件是否残留。这些旧分享首次撤回时仍使用当时的存储配置尝试删除。命令不会批量重试旧记录，如有失败请核对原存储和服务日志中的对象路径。

### 暂停所有成片分享

在 `deploy/.env` 中设置 `FRAMEOUT_DISABLE_FILM_SHARING=1`，重建所有 `api` 实例。账号服务拒绝新上传，返回 403（`FILM_SHARING_DISABLED`）。原链接的播放页、视频、分镜和角色图均返回 404，包括 HEAD 和分段请求。暂停不会删除文件，也无法收回已下载、缓冲或正在传输的内容。

作者仍可在「帧外账号 → 我的成片分享」查看记录和撤回分享。`GET /api/account/shares` 返回 `enabled=false`，每条记录的 `url` 为空。保留私有存储配置，才能在撤回后清理文件。未暂停分享时若缺少存储桶或公网地址，公开访问同样不可用，新上传返回 503（`SHARING_OFF`）。

留空或填 `0` 并重建 `api` 实例后，在公网地址和存储配置正常时，未撤回且未到期的旧链接恢复可用。恢复前请撤回不再对外开放的分享。其他配置值会使 `pnpm cloud:check` 和账号服务启动检查失败。

### 限制新链接的有效期

在 `deploy/.env` 设置 `FRAMEOUT_FILM_SHARE_MAX_DAYS=7` 并更新所有 `api` 实例，可让新链接最长有效 7 天。可填 1 到 36500 的整数，留空时默认长期有效。修改配置不会追溯更改旧链接。升级时账号服务会给 `film_shares` 添加可空的 `expires_at` 列，旧数据保留。请先完成全部实例升级再启用限时链接，旧版服务不会检查到期时间。

登录后 `GET /api/account/shares/policy` 返回 `enabled`、`max_days` 和 `max_film_bytes`。上传表单可用 `expires_in_days` 指定更短的整天数，省略时采用服务上限，超限返回 422。有效期从成片和图片存好时算起，每天 24 小时，链接返回的 `expires_at` 为 UTC 时间或空值。

到期后播放页和媒体新请求均返回 404，已有缓冲或下载不受影响。作者仍能在分享列表看到过期记录，撤回可触发私有文件清理。仅到期不会自动删除文件。

### 限制新分享的 MP4 大小

在 `deploy/.env` 设置 `FRAMEOUT_FILM_SHARE_MAX_MIB=50` 可将单个 MP4 上限降至 50 MiB。可填 1 到 250 的整数，留空默认 250 MiB。即使暂停分享，非法值也会使 `pnpm cloud:check` 和账号服务启动检查失败。

预检通过后，首次升级执行 `docker compose --env-file deploy/.env up -d --build api app`。后续调整上限或清空变量恢复默认值时，重新创建所有 `api` 实例即可。旧版账号服务仍按 250 MiB 处理。新版客户端连接旧服务时也按此值提示。

账号服务按 MP4 实际字节数检查（1 MiB 等于 1,048,576 字节），刚好达到上限可以分享。超限返回 413（`SHARE_TOO_LARGE`），不会写入对象存储。已有链接不受影响。每张附图上限仍为 2 MiB，含附图的整个请求上限仍为 300 MiB。

导出后展开「分享成片」，客户端先检查是否允许分享，再按 `max_film_bytes` 显示上限和超出量。设置变更导致上传被拒绝时，客户端会重新读取设置，不会自动重传。查看[中文示例](images/film-share-size-zh.png)和[英文示例](images/film-share-size-en.png)。

## 在其他机器构建后传入

先在服务器运行 `uname -m` 确认架构：`x86_64` 对应 `linux/amd64`，`aarch64` 对应 `linux/arm64`。以下以 AMD64 为例：

```bash
docker buildx build --platform linux/amd64 --load -t frameout:local .
docker buildx build --platform linux/amd64 --load -t frameout-api:local -f apps/api/Dockerfile .
docker save -o frameout-image.tar frameout:local frameout-api:local
```

将 `frameout-image.tar`、`compose.yaml`、`deploy/Caddyfile` 和已填写的 `deploy/.env` 传入服务器相同的项目目录结构，再运行：

```bash
docker load -i frameout-image.tar
docker compose --env-file deploy/.env up -d --no-build
```

Caddy 镜像也需要服务器能够拉取；无法拉取时，可在同架构构建机上拉取 `caddy:2-alpine`、`postgres:17-alpine` 并用 `docker save` / `docker load` 一并传入。

## 引擎 API 生成限额（可选）

静态令牌在 `FRAMEOUT_API_TOKENS` 中按 `名字:令牌` 填写，多项用英文逗号分隔。每项只用一个英文冒号，令牌至少 24 位。同一令牌只能分配给一个调用方，否则 `pnpm cloud:check` 和应用启动都会报错。轮换时可用同一个名字同时配置新旧令牌，待调用方切换后再移除旧令牌。

向其他系统开放 `/api/v1/images` 和 `/api/v1/videos` 时，生成费用由服务器配置的服务商 Key 承担。可以在 `deploy/.env` 按调用方设置限额。修改后重新执行 `docker compose --env-file deploy/.env up -d`。

```dotenv
FRAMEOUT_API_LIMITS='{"*":{"concurrent":2,"daily":50},"studio":{"daily":100},"user:7":{"daily":0}}'
```

- `*` 给每个调用方独立的默认额度。`studio` 对应 `FRAMEOUT_API_TOKENS` 里的名字，同名令牌共用额度。个人令牌按账号 `user:<用户 ID>` 计算。单独设置的字段覆盖默认值。
- `concurrent` 统计所有排队和执行中的任务，跨天仍占名额。`daily` 统计当天受理的任务数，UTC 每日零点重置。示例中 studio 最多同时有 2 个任务，每天能提交 100 次，账号 7 禁止提交。两项均为非负整数，未配置的项不限。配置格式错误会阻止启动。
- 图片和视频共用额度。每个已受理的任务计一次，失败、中断、取消、删除不退次数。查任务、下载结果、上传素材、渲染及未受理的请求均不计次。次数不能直接换算为服务商账单。
- 单个调用方超限返回 HTTP 429，`error.code` 为 `CONCURRENCY_LIMIT_EXCEEDED` 或 `DAILY_LIMIT_EXCEEDED`。请求不会入队或发给服务商。核对用量失败返回 HTTP 503 和 `USAGE_UNAVAILABLE`。

用同一令牌查询自己的用量，令牌放在环境变量 `FRAMEOUT_TOKEN` 中。

```bash
curl -H "Authorization: Bearer $FRAMEOUT_TOKEN" "https://$FRAMEOUT_DOMAIN/api/v1/usage"
```

```json
{"caller":"studio","date":"2026-01-02","active":1,"submitted":8,"limits":{"concurrent":2,"daily":100}}
```

`active` 是当前并发数，`submitted` 是当天提交次数，限额为 `null` 表示不限。保留 `app_data` 卷中的任务目录及其 `usage/` 子目录，重启后会恢复用量。每个任务目录由一个引擎进程管理，多实例之间不共享额度。

### 限制引擎 API 未完成任务总数

多个调用方共用一个引擎时，可在 `deploy/.env` 设置 `FRAMEOUT_API_MAX_ACTIVE=4`，让所有静态令牌和个人令牌合计最多保留 4 个排队或执行中的图片、视频生成任务。留空时不设总上限，设为 `0` 暂停受理新的生成任务。只接受非负十进制安全整数或空值，其他值会使 `pnpm cloud:check` 和应用启动失败。预检通过后运行 `docker compose --env-file deploy/.env up -d --build app` 应用配置。

- 总上限按单个引擎进程计算。跨天和重启后仍未完成的 API 任务继续占用名额，任务结束或取消后释放。调低上限不会主动取消已有任务，仍可查询和取消。桌面端本地任务和渲染不占名额。
- 提交到 `/api/v1/images` 或 `/api/v1/videos` 时，先核对调用方自己的限额，再检查总名额。总名额已满或暂停受理时返回 HTTP 429 和 `API_CAPACITY_EXCEEDED`。该请求不入队、不扣每日次数，也不会发给服务商。请等名额释放或管理员恢复受理后再提交。
- `GET /api/v1/usage` 仍只返回当前调用方的用量和个人限额。即使个人额度有余，也可能因引擎已满而无法提交。

### 限制引擎 API 单文件上传大小

在 `deploy/.env` 设置 `FRAMEOUT_API_FILE_LIMIT_MB=50`，可将 `POST /api/v1/files` 的单个素材限制为 50 MiB。留空默认 500 MiB。只接受 1 至 500 的十进制整数，不带单位。1 MiB 为 1,048,576 字节。无效值会使 `pnpm cloud:check` 和应用启动失败。

预检通过后运行 `docker compose --env-file deploy/.env up -d --build app`，各应用实例应使用同一上限。清空变量并重建可恢复默认值。客户端可读取 `GET /api/v1/openapi.json` 中的 `paths["/files"].post.requestBody["x-max-bytes"]` 获取当前字节上限。反向代理的请求体上限更低时，代理可能先拒绝请求。

静态令牌和个人令牌共用这一上限。请用对应的 `Content-Type` 直接发送图片、音频或视频的原始字节。引擎先核验令牌，再检查声明的 `Content-Length` 和实际读取的文件大小。分块上传同样受限，压缩请求还会检查解压后的大小。恰好达到上限可上传，超限返回 `413 BODY_TOO_LARGE` 和包含上限的 JSON 错误信息，不保存文件或索引。

降低上限不会删除已上传的素材，也不会改变项目素材、成片分享、本机 Agent 文件传输或 JSON 请求的限制。

### 升级 Caddy 上传配置

旧版 `deploy/Caddyfile` 可能在请求到达应用前就拒绝超过 16 MiB 的文件。升级时请同步更新该文件。若 Caddy 已运行，可在项目根目录执行以下命令，重新挂载并加载新配置。此操作只重建 Caddy 容器，可能短暂中断访问。后续仅调整 `FRAMEOUT_API_FILE_LIMIT_MB` 时只需更新 `app`。

```bash
docker compose --env-file deploy/.env up -d --no-deps --force-recreate caddy
```

随附配置保留普通请求的 16 MiB 上限。团队交付表单仍为 101 MiB，成片分享表单仍为 300 MiB。以下写入使用各自的请求体上限，应用仍会独立校验令牌、权限及文件大小。

| 请求 | Caddy 上限 |
| --- | --- |
| `POST /api/v1/files`（含末尾斜线） | 500 MiB，可在应用端继续下调 |
| `POST /api/v1/projects/{id}/media` 的图片、视频和音频 | 100 MiB |
| 工作台通过 `PUT /api/storage/{key}` 保存二进制数据，或通过 `POST /api/storage/{key}/create` 迁移素材或项目 | 110 MiB，使用 `application/octet-stream` |

### 删除生成任务和结果

任务结束后，用原调用方的令牌请求 `DELETE /api/v1/tasks/{id}`。删除不会退回当天的生成次数。启用 S3 时，请为 `FRAMEOUT_S3_PREFIX` 下的 `tasks/` 目录授予删除权限，清理完成前请保留原桶和前缀配置。

- `204` 表示已删除。服务器会等待该任务的上传结束，先清理对象存储中的结果，再删本机结果，最后移除任务记录。
- `404 NOT_FOUND` 表示当前调用方找不到该任务，包括此前已成功删除的情况。`409 NOT_FINISHED` 表示任务仍在排队或执行，请等任务结束。
- `503 USAGE_UNAVAILABLE` 表示无法核对用量，尚未开始清理。请检查任务目录及 `usage/` 子目录。
- `503 TASK_DELETE_FAILED` 表示结果或记录清理失败，仍可查询任务，结果可能已部分删除。检查对象存储和本机文件系统后，用相同任务 ID 重试 `DELETE`。重试删除不会重新发起生成。

## 多处编辑一个自托管项目

在其他页面或通过项目 API 更新了同一份画布后，旧页面继续保存会提示冲突。点击「备份草稿」并确认文件已下载，再刷新读取服务器版本。若要保留这份草稿，在项目大厅选择「恢复项目」导入备份，得到一个独立副本。未备份的改动只留在当前页面，强制退出会丢失。

在不同页面分别新建项目或更新互不冲突的列表字段时，服务器会保留这些更改。刷新可查看其他页面新增的项目。同一项目被改成不同标题，或一处移入回收站、另一处继续编辑时，页面会提示冲突。遇到列表保存失败，先重试，离开前请备份还未同步的项目。恢复备份时若无法确认服务器是否已保存项目，请先在项目大厅确认列表状态，避免重复导入。

请同步更新 Web 页面和应用服务，刷新旧页面。新版会核对画布、历史版本和个人世界观文件，反向代理需要透传请求及响应中的 `X-Frameout-Revision` 和 `X-Frameout-Related-Revision`。同一存储目录仅由一个引擎进程读写。旧客户端无条件写入仍可覆盖文件。版本检查不自动合并两份画布，也不保证多文件原子提交。

### 恢复个人世界观

个人世界观由多个项目共用。同一账号的两个页面即使分别编辑不同世界观，也会保存到同一个文件。出现[版本冲突](images/world-conflict.png)或无法确认保存结果时，先复制当前输入框中尚未保存的文字。刷新页面核对已有内容后，再补上缺少的修改。

如果看到[世界观文件损坏](images/world-recovery.png)，先点击「下载原文件」。下载保留当前文件的字节，不包含角色设定图等媒体。管理员可按以下步骤恢复。

1. 暂停该账号的编辑，确认账号数字 ID，保留当前数据副本。Compose 默认将文件保存在 `app_data` 卷内，容器路径为 `/data/storage/users/<账号 ID>/frameout-worlds-v1`。自定义部署把 `/data/storage` 换成 `FRAMEOUT_STORAGE_DIR` 的实际路径。
2. 从该账号的可用备份中恢复世界观文件。核对备份所引用的 `media-*` 图片是否仍在同一用户目录。缺少图片时从相同时间点的备份补回对应文件，保留用户的其他项目和素材。
3. 在世界观页点击「重试」，检查世界观名称、造型和图片。若只有[剧集读取失败](images/world-episodes.png)，请检查该账号的项目文件。修复后再次点击左侧当前世界观即可重新读取。

桌面端的文件位于本机应用数据目录下的 `storage/frameout-worlds-v1.data`，请使用桌面端的备份。使用本机浏览器存储时，请保留原浏览器的网站数据。

## 登录有效期（可选）

默认登录后保持 30 天。若希望每 8 小时重新登录，在 `deploy/.env` 中设置 `FRAMEOUT_SESSION_MINUTES=480`，运行 `pnpm cloud:check` 后重建 `api` 服务。取值为 1 到 43200 的整数分钟，留空时使用默认值。其他值会使预检和服务启动失败。

注册、密码登录和企业登录均从签发会话时开始计时，使用中不会自动续期。到期后需重新登录才能访问账号服务。更改配置只影响新会话，已有会话沿用原到期时间。个人 API 令牌和企业代发令牌使用[单独的有效期设置](#设置个人令牌有效期)。

## 关闭邮箱密码注册（可选）

需要控制谁能新建账号时，可单独关闭邮箱密码注册，无需配置企业登录。先创建所需账号，确认管理员和成员都能登录。没有配置企业登录时，关闭注册后新用户需等待管理员重新开放注册。

1. 在 `deploy/.env` 中填入 `FRAMEOUT_DISABLE_REGISTRATION=1`。只接受空值、`0` 和 `1`，其他值会让 `pnpm cloud:check` 和账号服务启动检查失败。
2. 运行 `pnpm cloud:check`，通过后执行 `docker compose --env-file deploy/.env up -d --build api`，为所有账号服务实例应用同一配置。刷新网页或重新打开桌面应用后，登录表单不再显示「注册新账号」。已有账号仍能登录，已签发的会话和个人 API 令牌继续有效。
3. 要恢复注册，清空该变量或改为 `0`，重新预检、更新全部账号服务实例并刷新客户端。默认允许邮箱密码注册。已启用的 `FRAMEOUT_OIDC_ONLY` 或 `FRAMEOUT_OIDC_DISABLE_PASSWORD` 会继续限制注册，需按下节单独调整。

关闭期间，新旧团队邀请都不能用来开通邮箱密码注册。已有账号可以照常加入。若站点允许企业登录自动创建账号，没有账号的受邀人可用匹配邮箱的企业身份首次登录。两种开户方式都关闭时，请联系管理员。邮件邀请的有效期继续计算，过期后需请创建者重发。未启用 SMTP 时，尚未注册的本机邀请会保留到账号创建或邀请被取消。

只启用此开关时，`GET /api/account/oidc/config` 返回 `only: true`，即使 `enabled: false` 也隐藏注册入口。直接提交 `POST /api/account/register` 返回 403 和 `REGISTRATION_DISABLED`。企业登录、首次登录自动创建账号及原有 OIDC 限制保持不变。

## 企业账号登录（可选）

支持任何符合 OpenID Connect 的身份提供方（授权码 + PKCE）。

1. 在身份提供方新建一个 Web 应用，回调地址填 `https://你的域名/api/account/oidc/callback`，授权范围要包含 `openid email profile`。
2. 在 `deploy/.env` 填 `FRAMEOUT_OIDC_ISSUER`（签发方地址，帧外会读它的 `/.well-known/openid-configuration`）、`FRAMEOUT_OIDC_CLIENT_ID`、`FRAMEOUT_OIDC_CLIENT_SECRET`；可选 `FRAMEOUT_OIDC_NAME`（按钮上的名字）和 `FRAMEOUT_OIDC_ONLY=1`（关掉邮箱密码注册）。
3. 重新执行 `up -d`。登录框会出现「用企业账号登录」。

默认保留密码登录和注册。将 `FRAMEOUT_OIDC_ONLY=1` 用于迁移期，此时仅关闭注册，已有账号仍能用密码登录。若要求所有新登录都走企业身份提供方，请先用测试账号验证登录与回调，再单独设置 `FRAMEOUT_OIDC_DISABLE_PASSWORD=1` 并重建账号服务。该开关同时禁止密码注册和密码登录。刷新页面后登录表单只显示企业登录按钮。已有会话和 API 令牌继续遵循各自的到期和撤销规则。

企业登录回调目前由 Web 站点接收。严格模式下，连接该站点的桌面端会显示 Web 站点地址，无法在桌面应用内新登录。需要桌面端密码登录时请保留迁移模式。

限制模式要求填写签发方、客户端 ID、密钥和站点地址。缺少配置或开关值错误时，账号服务会停止启动。需要恢复密码登录时将 `FRAMEOUT_OIDC_DISABLE_PASSWORD` 清空并重建账号服务。

首次企业登录默认按邮箱创建账号。若该邮箱已有账号，只有身份提供方明确返回 `email_verified: true` 时才会关联。

### 暂停企业登录自动创建账号

需要先由管理员安排开户时，在 `deploy/.env` 中设置 `FRAMEOUT_OIDC_DISABLE_PROVISIONING=1`。已绑定的企业身份仍可按签发方和 `sub` 登录。新身份仍能通过已验证的邮箱关联已有账号。找不到对应账号时，系统会拒绝此次登录，不创建账号、身份绑定或会话，也不会消耗团队邀请。已签发的会话和令牌继续有效。

此设置单独生效时仍允许邮箱密码注册。要暂停两种开户方式，请先创建所需账号，验证管理员可以登录，再同时设置 `FRAMEOUT_DISABLE_REGISTRATION=1`。已有的 `FRAMEOUT_OIDC_ONLY` 和 `FRAMEOUT_OIDC_DISABLE_PASSWORD` 仍按上节规则生效。

1. 填好企业登录配置和站点地址（Compose 从 `FRAMEOUT_DOMAIN` 生成 `FRAMEOUT_PUBLIC_URL`）。开关只接受空值、`0` 和 `1`。值非法或启用时缺少必填配置会导致预检和账号服务启动失败。
2. 运行 `pnpm cloud:check`，通过后执行 `docker compose --env-file deploy/.env up -d --build api app`。旧版 Compose 和账号服务无法执行此限制，请更新全部实例。同步升级 Web 服务并刷新网页以查看[受邀人登录提示](images/oidc-provisioning.png)。旧客户端仍可能提示首次使用企业登录，或只显示通用登录失败。
3. 开启后，`GET /api/account/oidc/config` 包含 `provisioning_disabled: true`。若需创建账号，账号服务的 `POST /oidc/callback` 返回 `403 OIDC_PROVISIONING_DISABLED`。浏览器跳回站点后，登录表单会提示联系管理员。
4. 恢复自动开户时清空该变量或填 `0`，重新预检并更新所有账号服务实例。刷新网页后重新发起登录。此前被拒绝的回调不能重复使用。

已安装开发依赖后，可在仓库根目录离线验证暂停、恢复和身份关联。以下测试使用模拟身份提供方和本地数据库。

```sh
(cd apps/api && uv run --offline --locked pytest -q tests/test_oidc_provisioning.py)
pnpm --filter @frameout/server exec vitest run src/oidc-provisioning.test.ts src/oidc.test.ts
```

### 企业后台代发个人令牌

须先完成企业登录配置。另用 `openssl rand -hex 32` 生成专用的 `FRAMEOUT_TOKEN_OPERATOR`，填入部署环境后重建 api 服务。留空则关闭。它能代表本签发方下的任何已绑定用户，请仅存放在受信任的企业后台，禁止写入浏览器、桌面设置、URL 或日志。建议用反向代理限制该路径的来源地址。

企业后台验证当前用户身份后，从可信的登录会话读取帧外所用 OIDC 客户端对应的 `sub`，通过 HTTPS 直连云端，携带 `Authorization: Bearer <专用运维令牌>` 和 `Content-Type: application/json`。请勿直接采用前端传入的用户 ID。

- `POST /api/account/enterprise/tokens`，请求体 `{"subject":"员工的 sub","name":"剪辑助手"}`。201 响应只在这一次返回 `token` 明文，请保留 `id` 用于撤销。响应不确定时先让用户在帧外账号设置检查已有令牌，避免重复签发。
- `POST /api/account/enterprise/tokens/revoke`，请求体 `{"subject":"员工的 sub","token_id":123}`。204 表示令牌已撤销。用户也可在帧外账号设置中自行撤销。
- `POST /api/account/enterprise/tokens/revoke-all`，请求体 `{"subject":"员工的 sub","scope":"sessions_and_tokens"}`。仅接受这两个字段，必须明确确认该范围。请勿添加 `token_id`、签发方或查询参数。204 空响应表示已在同一事务中撤销该帧外账号当前的全部登录会话（含密码登录）和全部个人 API 令牌（含企业代发）。重复调用仍返回 204，每次都作用于调用时已有的凭据。

只认本机配置的签发方和已通过企业登录绑定的用户。未绑定的身份或不属于该用户的令牌返回 404。代发和个人创建共用每人的有效令牌上限，默认 20 个，超限返回 409。运维令牌本身不能访问用户项目，创建的个人令牌与用户自己创建的权限相同。

使用 SQLite 的独立账号服务升级前，请暂停签发和撤销，升级全部账号实例后刷新令牌列表。首次启动会从现有令牌的最大编号初始化 `api_token_sequence`，已有令牌编号保持不变。此后个人创建和企业代发共用递增编号，撤销后不再复用。请随账号数据库备份和恢复这张表。升级前已删除的编号无法追溯，请勿重放旧版积压的数字编号撤销请求。使用请求编号代发的令牌可按下文核对和撤销。Compose 默认使用 PostgreSQL，沿用数据库原有序列。

员工离职时，先在身份提供方禁用该身份，再由获授权的运维人员从可信目录核对签发方和 `sub` 后调用全量撤销。设备丢失时也可执行此操作，所有设备都需要重新登录。请确保已升级所有账号服务和 Web 代理实例。项目存储、引擎和远程 MCP 会在下一次请求时重新验证个人凭据。凭据失效返回 401，账号服务故障时拒绝访问并返回 503。

此操作保留账号及其身份绑定、项目、余额和团队成员关系，不会取消已提交的任务或阻止后续计费，也不会吊销静态引擎令牌、运维令牌或身份提供方的会话。仍可用的密码和企业身份可以再次登录，运维后台也可再次代发令牌。请在执行前停用其他登录途径及后台自动签发。若有已通过鉴权的登录或签发请求仍在处理，等待它们结束后再撤销一次。

### 按请求编号代发与核对

企业后台需要在超时后核对结果时，使用以下三条接口。它们沿用上述企业运维授权，只能直连站点。先升级账号服务和 Web 代理，再启用新流程。旧接口仍可使用，旧接口的签发无法通过请求编号查询。

1. 在后台生成全站唯一的小写 UUID v4，并把编号与员工身份、签发参数一起持久保存。不要放入工号、邮箱或凭据。向 `POST /api/account/enterprise/tokens/issue-once` 提交下方 JSON。成功时返回 201，明文令牌只在首次成功响应中出现，名称和有效期限制沿用常规代发规则。
2. 超时或收到 409 `REQUEST_ALREADY_USED` 时，向 `POST /api/account/enterprise/tokens/status` 提交相同的 `subject` 和 `request_id`，只提交这两个字段。响应只有 `state` 和 `expires_at`。状态为 `active`、`expired` 或 `revoked`，到期时间为 UTC，长期有效或已撤销时为 `null`。
3. 请求还在处理时也可能暂时查不到。先核对接口与身份绑定，仍未确认时仅使用原编号和原参数重试。不要自动换号、退回普通代发或按名称猜测令牌。已用编号再次签发会被拒绝。若首次请求因名额已满返回 409 `TOO_MANY_TOKENS`，释放名额后可用原编号重试。
4. 如果令牌已签发但未能妥善接收明文，向 `POST /api/account/enterprise/tokens/revoke-request` 提交同样两个字段。204 表示该次签发已撤销，可重复调用。确认后再用新编号申请替代令牌。未找到本身份的签发记录时，查询和撤销均返回 404。

```json
{
  "subject": "员工的 sub",
  "request_id": "610cd62d-0ac8-4a91-b822-356434beea68",
  "name": "剪辑助手",
  "expires_in_days": 7
}
```

请求必须使用 `application/json`，不接受查询参数或重复字段。首次升级旧库时请先启动一个账号服务实例补齐表结构。为防止撤销后重放，数据库会长期保留已签发的请求编号与身份绑定记录，撤销时删除令牌本身。清理或恢复数据库时请一并保留 `enterprise_issues` 表。

### 关闭用户自助创建 API 令牌

在 `deploy/.env` 设置 `FRAMEOUT_DISABLE_SELF_SERVICE_TOKENS=1`，更新所有 `api` 实例并刷新设置页。无需启用企业登录。留空或填 `0` 时允许用户自助创建。其他值会使 `pnpm cloud:check` 和账号服务启动检查失败。

开启后，「帧外账号 → API 令牌」隐藏创建表单。`GET /api/account/tokens` 返回 `can_create: false`，直接调用 `POST /api/account/tokens` 也会收到 403 和 `SELF_SERVICE_TOKENS_DISABLED`。已签发的令牌仍按原有期限生效，用户仍能查看列表和撤销令牌。

已配置企业代发时，运维后台仍可通过 `POST /api/account/enterprise/tokens` 签发，沿用有效期和数量上限。若未配置代发，开启此限制后将无法签发新的个人令牌。静态引擎令牌不受影响。

### 设置个人令牌有效期

在 `deploy/.env` 中设置 `FRAMEOUT_PAT_MAX_DAYS=30` 并重建 `api` 服务。个人创建和企业代发的新令牌默认 30 天后到期，也可选更短的有效期。接受 1 至 36500 的整数，配置无效时 `pnpm cloud:check` 和账号服务都会提示错误并退出。留空时用户仍可主动设定到期天数，默认长期有效。这项设置不改变已有令牌、登录会话、静态引擎令牌或运维令牌。首次升级旧库时，先启动一个账号服务实例完成表结构更新，再启动其他实例。

- 允许自助创建时，用户在「帧外账号 → API 令牌」填有效天数。企业后台可向 `POST /api/account/enterprise/tokens` 提交 `{"subject":"员工的 sub","name":"剪辑助手","expires_in_days":14}`。个人接口 `POST /api/account/tokens` 支持相同的 `expires_in_days`，无需 `subject`。超出上限或传入非正整数返回 422。
- `GET /api/account/tokens` 返回当前上限 `max_days`。创建响应和列表中的 `expires_at` 是 UTC 到期时间，`null` 表示长期有效。一天按签发时起 24 小时计算，页面显示本地时间。
- 到期后，使用该令牌的新请求返回 401。已过期记录仍可查看和删除，不占用有效令牌名额。
- 升级时会给旧库补充可空的到期时间列。请先升级全部账号服务实例再启用策略，旧版本不会检查到期时间。

![API 令牌列表显示长期有效、已过期和到期时间，创建时可指定天数](images/token-expiry.png)

### 设置每人的有效个人令牌上限

在 `deploy/.env` 中设置 `FRAMEOUT_PAT_MAX_PER_USER=5` 并重建 `api` 服务，即可将每个账号同时有效的个人 API 令牌限制为 5 个。自助创建和企业代发共用名额，长期有效的令牌也计入。可填 1 至 20 的整数，留空时默认 20。配置无效时，`pnpm cloud:check` 和账号服务都会报错退出。请在所有账号服务实例上使用相同配置。

调低上限不会撤销已有令牌。有效数量达到或超过上限时，新建请求返回 409（`TOO_MANY_TOKENS`）。删除或到期后，只有有效数量低于上限才能再创建。需要不中断调用地轮换令牌时，请预留一个名额，先创建新令牌并更新调用方，再删除旧令牌。

「帧外账号 → API 令牌」显示有效数量、上限和剩余名额。页面根据 `GET /api/account/tokens` 返回的上限 `max_tokens`、服务器时间 `server_time` 和令牌到期时间计算用量。其他设备刚修改过令牌时，可点击「刷新令牌」。创建时若名额已满，页面会自动刷新列表并保留输入，不会重复提交。旧版服务未返回上限时，页面仍可管理令牌，不显示用量。

![API 令牌列表中有两个有效令牌和一条过期记录，页面提示如何释放名额](images/token-capacity.png)

## 自定义视频服务清单

桌面版可在「API 设置」导入。自托管服务可把 JSON 放进 `FRAMEOUT_MANIFESTS_DIR` 指向的目录。清单描述提交和轮询请求、返回状态与结果，凭据在设置里另填。每个服务使用不同的 `baseUrl`。

![桌面版在导入视频服务清单前显示服务地址和确认按钮](images/desktop-manifest-confirmation.png)

```json
{
  "id": "example-video",
  "label": "Example Video",
  "baseUrl": "https://video.example.com/v1",
  "authScheme": "Bearer",
  "defaultModel": "example-model",
  "durations": [3, 6],
  "resolutions": ["720p", "1080p"],
  "routes": { "create": "^/jobs$", "poll": "^/jobs/([a-zA-Z0-9_-]+)$" },
  "create": {
    "path": "/jobs",
    "body": {
      "model": { "$ref": "request.model" },
      "prompt": { "$ref": "request.prompt" },
      "duration": { "$ref": "request.duration" },
      "resolution": { "$ref": "request.resolution" }
    }
  },
  "poll": { "path": "/jobs/{{taskId}}" },
  "response": {
    "taskId": { "$ref": "response.id" },
    "status": { "$ref": "response.status" },
    "video": { "$ref": "response.video_url" }
  },
  "statuses": { "pending": "queued", "running": "running", "done": "succeeded", "failed": "failed" }
}
```

- `durations` 和 `resolutions` 可省略，省略时继续显示帧外的默认选项。声明后，第一项是当前配置不适用时的默认值。
- `authScheme` 可填写服务使用的请求头方案，例如 `Bearer` 或 `Token`。使用可灵旧版 AK/SK 签名的服务填 `KlingJWT`，使用 HTTPS，凭据按 `Access Key:Secret Key` 填写。
- 导入的服务使用你自己的凭据，由服务商计价。帧外余额付费只开放给已定价的内置服务。

## 从项目渲染成片

启用账号服务并安装 FFmpeg 和 ffprobe。用个人令牌请求 `POST /api/v1/projects/{id}/render`，可传空对象 `{}` 使用默认参数。也可传 `{"version":"读到的项目版本","width":1920,"height":1080,"fps":30,"burnSubtitles":true}`，以及与 `/renders` 相同的 `metadata` 和 `callback`。默认字幕可开关。

服务端按提交时的项目快照合成镜头、原声、混入或替换音轨、循环配乐和字幕。成片需有 1 到 200 个镜头，含配乐循环最多 256 个音轨片段。项目版本已变化或成片素材未保存到服务器时返回 409。成功入队返回 202 和渲染 ID。用同一账号的个人令牌查询 `GET /api/v1/renders/{id}`，成功后从 `GET /api/v1/renders/{id}/result` 下载 MP4。

### 渲染期间保留输入素材

`POST /api/v1/renders` 从检查素材开始保留用到的上传文件和生成任务，覆盖排队、执行和重启后恢复的队列。此时删除同一调用方正在使用的素材（`DELETE /api/v1/files/{id}` 或 `DELETE /api/v1/tasks/{id}`）会返回 `409 RENDER_INPUT_IN_USE`。请等最后一个引用它的渲染结束再删除。未使用的文件可照常删除。

若素材已在删除，提交引用它的渲染也会返回 `409 RENDER_INPUT_IN_USE`。删除成功后请上传或选择其他素材。若删除中断且本机只剩记录，提交会返回 404，先完成清理再更换素材。

### 删除渲染记录和成片

对已结束的项目渲染或直接提交的渲染，用原调用方的令牌请求 `DELETE /api/v1/renders/{id}`。删除范围包括渲染记录和输出的 MP4，原项目、上传素材和生成任务保留。启用 S3 时，需允许删除 `FRAMEOUT_S3_PREFIX` 下 `renders/` 目录中的对象。

- `204` 表示删除完成。服务器先清理已配置的对象存储中的成片，再删除本机 MP4，最后移除渲染记录。
- `404 NOT_FOUND` 表示当前调用方找不到该渲染记录，包括此前已成功删除的情况。`409 NOT_FINISHED` 表示任务仍在排队或渲染，请等任务结束。
- `503 RENDER_DELETE_FAILED` 表示存储清理未完成。记录仍可查询，部分文件可能已删除，成片未必还能下载。检查原桶、前缀、删除权限和本机文件系统后，使用相同 ID 重试 `DELETE`。请保留原存储配置，以免遗漏远端副本。无需重新渲染。

## 发布后验收

用 `docker compose --env-file deploy/.env ps` 查看状态。Compose 等待数据库接受 TCP 连接，再依次启动账号服务、Web 服务和 Caddy。账号镜像带内部令牌请求本机 `/ready`，确认可以查询账号表。Web 镜像请求本机 `/api/ready`，确认它也能通过账号服务完成查询。两项检查都需要 HTTP 200 和 `status: ok`。使用预构建镜像时请一起更新 app 和 api，检查命令来自各自的镜像。

如果数据库中途断开，两项就绪检查会失败，连续失败达到阈值后容器显示 `unhealthy`。连接恢复后，下次检查通过即可恢复为 `healthy`。启动依赖只约束启动顺序，运行中不会因此关闭 Caddy。`/health` 和 `/api/health` 仍可用于检查服务进程是否存活。独立启动时，未配置内部令牌的 api 和未配置账号后端地址的 app 分别使用这两个存活检查。

- 访问 `https://你的域名/api/ready`。返回 200 且 `status` 为 `ok` 说明 Web 服务可以用内部令牌访问账号后端并查询账号表。503 表示账号链路未就绪，检查 api、db 与共享令牌。未接内部账号后端的独立桌面服务只需检查 `/api/health`。
- 用专用测试账号在 Web 建立团队并发布测试资产，再从桌面版登录同一账号核对团队和版本。重启后再次核对，完成后清理测试数据。无需购买模型调用或发送邀请。
- 访问 `https://你的域名/api/health`，应返回 `{"status":"ok","service":"frameout-api"}`。
- 打开首页，进入画布，上传图片或视频，试用镜头编排、缩放、返回首页再进入、刷新恢复。
- 从手机移动网络打开，再从微信聊天中的实际 HTTPS 链接打开。
- 真实生成仍需供应商 Key 和模型权限。服务器能够展示网页不代表服务器能够连接每个供应商；未使用真实 Key 验证前，不宣称出图或出片已通过。

API Key 仍只保留在访问者页面内存，并由后端用于当次转发。该部署不需要站点运营者提供公共 Key。不要把真实 Key 写入镜像、部署环境文件或分享出来。

项目结构和素材仍保存在各访问者的浏览器本地。不同设备不会自动同步，迁移到新域名也不会自动继承旧域名的本地数据。当前没有云端项目库或实时多人协作。

## 更新和停止

在服务器更新源码后，运行同一条 `docker compose --env-file deploy/.env up -d --build`。如果使用预构建镜像，先加载新镜像，再运行 `up -d --no-build --force-recreate app api`。停止服务使用：

```bash
docker compose --env-file deploy/.env down
```

接口只接受来自本站页面的请求，不需要另外配置允许的来源。更换主机名后需同时修改 DNS 和 `deploy/.env`，并重新执行 `up -d`。

参考：[Docker 多阶段构建](https://docs.docker.com/build/building/multi-stage/)、[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https)、[Caddy reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)。

## 远程 MCP 服务

其他智能体平台可以通过 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 直接连接 `https://你的域名/api/mcp`，使用服务器上的项目和任务。无需启动桌面版或安装本机插件。

### 配置连接

1. 按上文构建并启动整套 Compose 服务。MCP 随 `app` 提供，沿用同一个域名和 HTTPS 端口。自行部署时，Express 服务要同时配置 `FRAMEOUT_TASKS_DIR`、`FRAMEOUT_STORAGE_DIR`、`FRAMEOUT_ACCOUNT_API_URL` 和 `FRAMEOUT_INTERNAL_TOKEN`。缺少其中任何一项，接口返回 404。仅要读写项目和渲染时无需配置模型 Key。
2. 登录自托管的帧外，在「帧外账号 → API 令牌」为该平台创建一个个人令牌。将只显示一次的 `fo_pat_…` 保存到平台的密钥管理中。每个平台使用单独的令牌，便于撤销。令牌允许读写所属账号的服务器项目，请只交给可信平台。
3. 在平台选择 Streamable HTTP，填写上面的 URL，并让每个请求携带 `Authorization: Bearer <个人令牌>`。不要把令牌放进 URL、工具参数或提示词。服务只接受个人令牌，登录凭证和运维配置的静态引擎令牌都不能用于连接。仅支持 OAuth 登录的平台无法直接接入。
4. 让客户端列出工具，再调用 `engine_list_projects`，参数为 `{}`。新账号会得到空项目列表，这一步不触发模型调用。服务器按请求验证身份，若平台停用，在「API 令牌」中删除对应令牌即可阻止下一次 MCP 请求。

服务按请求返回 JSON，不保留会话。平台需要转发 `Authorization`、`Content-Type`、`Accept` 和 `MCP-Protocol-Version` 请求头。跨站浏览器请求会被拒绝，建议由智能体平台的服务端发起请求。连接失败时，401 表示凭据缺失或无效，403 表示来源不允许，503 表示账号服务不可用。已认证的 GET 或 DELETE 返回 405，工具调用走 POST。

### 工具与文件传输

远程服务提供本机插件的 10 个 `engine_*` 工具，只操作调用者在服务器上的数据。远程文件工具不接受本机或服务器路径，原来的本机插件仍可用 `path`。

| 工具 | 调用方式 |
| --- | --- |
| `engine_list_projects`、`engine_create_project`、`engine_get_project`、`engine_edit_project` | 列出、新建、读取、修改服务器项目。编辑时带上刚读到的 `version`，出现 `VERSION_CONFLICT` 时重新读取后再决定如何修改。 |
| `engine_generate`、`engine_status` | 生成图片或视频，按返回的 `id` 查询生成或渲染进度。生成需运维配置对应的 `FRAMEOUT_PLATFORM_<服务商>_KEY`，使用该 Key 可能产生费用。请先确认费用，若提交超时先核对任务再决定是否重试。 |
| `engine_upload`、`engine_render` | 上传 `{ "mimeType": "image/png", "base64": "…" }`，返回文件 ID。渲染示例为 `{ "spec": { "clips": [{ "source": { "file": "file_…" }, "duration": 2 }] } }`。也可以用 `{ "task": "api_…" }` 引用生成结果。 |
| `engine_import_media` | 将生成结果放上画布，传 `{ "projectId": "…", "taskId": "api_…" }`。也可用 `mimeType` 和 `base64` 两个字段代替 `taskId`。 |
| `engine_download` | 传 `{ "id": "render_…" }` 或生成任务 ID，得到 `mimeType` 和 `base64`。大文件返回 `downloadPath`，用同一个人令牌向帧外同一站点 GET 该相对路径，若重定向到对象存储，勿向其他站点转发令牌。 |

内嵌文件按解码后大小计算，上限为 8 MiB。Base64 采用标准编码，不含 data URL 前缀。较大的上传可通过引擎 API 的 `POST /api/v1/files` 直接提交原始字节，并按需调整反向代理的请求体上限。已在服务端生成的素材可以直接传任务 ID 导入项目，单个项目素材上限为 100 MiB。

## 设置账号计价倍率

在 `deploy/.env` 中设置 `FRAMEOUT_MARKUP=1.2`，使用帧外账号个人或团队余额时，模型调用和配音的基础价格会乘以 1.2，再按次向上取整到分。使用个人 Key 的调用不受影响。

留空或未设置时倍率为 1。可填大于等于 1 的有限十进制数。无效值会使 `pnpm cloud:check` 和 `app` 启动失败。旧版 Compose 没有传递这项设置，升级前请核对环境文件及 shell 中已有的同名变量。预检通过后，重建全部 `app` 实例使配置生效。

多实例须使用相同倍率。建议先更新服务端和客户端，再调整倍率。升级前已登录的用户可在账号设置刷新余额，查看计价倍率。新版生成请求带有报价倍率时，如果倍率已变，服务端会在冻结前拒绝本次提交，刷新并确认新报价后再手动提交。已提交视频仍可查询。未随请求发送倍率的旧客户端和旧任务沿用执行时的服务端计价，因此切换前请先处理待提交任务。

## 使用账号余额配音

在云端 app 服务设置 `FRAMEOUT_PLATFORM_VOICE_KEY`，按所需音色开通豆包语音合成 2.0 或 3.0。未设置时仍能用自己的 Key。用户登录后在「帧外账号」的付费方式中选择「台词配音」使用余额。试听也会单独计费。识别录音仍使用个人 Key。

每句按去掉首尾空白后的文本计算，2.0 每万字符 3 元，3.0 每万字符 1.5 元且一个汉字计两字符。乘以 `FRAMEOUT_MARKUP` 后逐句向上取整到分。服务端核对报价，先冻结再请求一次，成功结算，失败解冻。中断或结算结果不明时先核对账单。已提交的一句可能仍会完成并扣费。账单只记录计费字符数，不包含台词。

## 控制团队镜头交付

在 `deploy/.env` 修改以下变量，更新所有账号服务实例。修改只影响团队分集的新交付，已有视频仍按当前团队和剧集权限播放、审片。个人项目、本机导出和成片分享不受影响。

| 变量 | 留空时 | 设置方式 |
| --- | --- | --- |
| `FRAMEOUT_DISABLE_TEAM_DELIVERY` | 允许交付 | 填 1 暂停新交付，0 或留空恢复 |
| `FRAMEOUT_TEAM_CLIP_MAX_MIB` | 100 MiB | 1 至 100 的整数，按视频文件的实际字节数检查 |
| `FRAMEOUT_TEAM_CLIP_MAX_SECONDS` | 900 秒 | 1 至 900 的整数，按客户端读取并提交的时长检查 |

例如，设置 `FRAMEOUT_TEAM_CLIP_MAX_MIB=20` 和 `FRAMEOUT_TEAM_CLIP_MAX_SECONDS=60` 后，单个镜头最多交付 20 MiB、60 秒。即使暂停交付，非法配置也会导致预检与账号服务启动失败。

团队成员通过 `GET /api/account/teams/{team_id}/delivery-policy` 读取当前限制。服务端在核对分工和版本后、写入团队视频存储前拒绝暂停期间的新交付（403）、超大文件（413）和申报时长超限（422）。账号服务不对视频做独立解码测时。文件大小检查发生在表单解析后，如需限制到站流量，请另行设置网关请求体上限并为表单头留出空间。

## 限制每个账号可创建的团队数

在 `deploy/.env` 中设置 `FRAMEOUT_TEAM_CREATION_LIMIT=3`，每个账号最多可创建 3 个团队。留空默认不限，填 `0` 暂停新建。只接受 0 到 9007199254740991 的十进制整数或空值。修改后运行 `pnpm cloud:check`，通过后用 `docker compose --env-file deploy/.env up -d --build api` 更新账号服务。所有实例都应使用同一配置。恢复不限时清空该变量并重复上述步骤。

升级前已创建的团队计入名额，受邀加入的团队不计入。达到或超过上限后，再建团队会收到 `409 TEAM_CREATION_LIMIT`。降低上限或暂停新建不影响已有团队、成员和邀请。每个团队可容纳的人数由下节单独控制。

旧账号服务不支持限额和重试去重，请先升级所有实例。首次升级时先启动一个实例创建 `team_creations` 表，备份和恢复时随账号数据库一起保留。新版客户端通过 `POST /api/account/teams` 提交 32 位小写十六进制 `request_id`。若响应丢失，请先核对团队列表，在同一表单用原名称重试。同一账号和编号的成功请求即使在降限后也返回原团队，改用其他名称会收到 `409 TEAM_REQUEST_CHANGED`。旧客户端仍受限额约束，但未提交编号时每次都视为新建。

## 限制每个团队的人数

在 `deploy/.env` 中设置 `FRAMEOUT_TEAM_MEMBER_LIMIT=12` 并更新全部账号服务实例，可以让每个团队最多容纳 12 人，包含创建者。可填 1 至 50 的整数，留空默认 50。无论是否使用 SMTP，部署预检和账号服务都拒绝无效配置。各实例应始终使用同一上限。

符合当前域名规则的邀请会预留一个名额。未注册的本机邀请也占用名额，取消后释放。邮件链接到期后不再占用名额，创建者仍能查看或取消记录。重发尚有效的邀请沿用原名额，重发已过期的邀请需要空位。确认加入或注册成功时把预留名额转为成员名额。

降低上限不会移除已有成员或删除已有邀请。如历史邀请超过剩余名额，按实际加入顺序分配。团队满员时服务返回 `409 TEAM_FULL`，本机账号仍可正常注册并加入有空位的其他团队。等成员退出或上调上限后，收件人可重试仍有效的邮件链接。本机用户由创建者再次输入同一邮箱邀请即可。取消多余邀请后才能把预留名额分配给其他人。

## 限制团队受邀邮箱域名

在 `deploy/.env` 中设置 `FRAMEOUT_TEAM_INVITE_DOMAINS=studio.example,dept.partner.example`，即可限定本站所有团队能邀请的邮箱。默认留空不限。只匹配完整域名，忽略大小写。这个示例允许 `editor@studio.example`，不含 `editor@sub.studio.example` 或 `editor@partner.example`。

用英文逗号分隔域名，条目两侧可留空格。每个域名至少两段，总长不超过 253 个字符。每段限 1 至 63 个英文字母、数字或连字符，首尾不能用连字符，末段不能全为数字。中文域名请填对应的 ASCII 编码。空条目、通配符、邮箱地址和网址会导致预检和账号服务启动失败。

运行 `pnpm cloud:check`，通过后用 `docker compose --env-file deploy/.env up -d --build api app` 更新服务。所有账号服务实例必须使用同一版本和配置。旧服务不执行限制，旧客户端可能仍显示重发按钮。仅修改配置时重建所有 `api` 实例即可。清空变量并重建可恢复不限。

- 规则不影响已有成员、注册、登录或创建团队。新邀请、重发和已发链接的预览与确认都按当前规则检查。域名受限时返回 `403 INVITE_DOMAIN_BLOCKED`，不发邮件。未启用 SMTP 时，已注册用户也不能通过受限邮箱直接加入，待注册用户开户后不会自动加入。
- 创建者可以[查看和取消受限邀请](images/team-invite-domains.png)。这类邀请不占名额，原邮件有效期继续计算。恢复允许后，未取消且未过期的邀请重新占位，原链接可继续确认，团队人数仍受上限约束。已在受限期间注册的本机用户需由创建者重新邀请。若不希望旧邀请恢复，请在放宽规则前取消。
- 域名匹配只检查邮箱地址。本机自动加入不验证邮箱所有权，需要收件人确认时请启用邮件邀请。

离线验证可在 `apps/api` 运行 `uv run --offline --locked pytest -q tests/test_invite_domains.py`，使用临时数据库并模拟发信。

## 发送团队邀请邮件

账号服务读取 `FRAMEOUT_SMTP_HOST`、`FRAMEOUT_SMTP_FROM` 和 `FRAMEOUT_PUBLIC_URL`。Compose 使用站点的 HTTPS 域名生成链接。发件服务需要认证时配置 `FRAMEOUT_SMTP_USER` 和 `FRAMEOUT_SMTP_PASSWORD`。默认使用 STARTTLS 和 587 端口，也可设 `FRAMEOUT_SMTP_TLS=ssl` 使用隐式 TLS 和 465 端口。`local` 仅供本机回环、不带认证的测试收件服务。

`FRAMEOUT_SMTP_HOST` 只填主机名或 IP，例如 `smtp`、`mail.example.com` 或 `2001:db8::1`。自定义端口单独填入 `FRAMEOUT_SMTP_PORT`，取值为 1 到 65535 的整数。把主机写成 `mail.example.com:587`、带协议的地址或带方括号的 IPv6 会导致 `pnpm cloud:check` 和账号服务启动报错。预检只检查格式，不连接邮件服务器。

开启后，收件人需要用对应邮箱登录或注册，点击确认才加入。邮件链接只能使用一次，数据库只保存链接凭证的摘要。团队详情中只有创建者能看到待邀请的邮箱、到期时间、是否过期和最早重发时间。创建者可以取消邀请，也可以在发出一分钟后重发。重发会立即替换旧链接。发送失败时系统提示创建者，并保留记录以便重发或取消。

在 `deploy/.env` 中设置 `FRAMEOUT_INVITE_DAYS=3` 可让新发和重发的链接从签发时起 72 小时后失效。可填 1 至 7 的整数，留空默认 7 天。即使未配置 SMTP，非法值也会导致部署预检和账号服务启动失败。修改配置并重建账号服务后，已发链接仍按签发时的期限生效。首次升级会为 `team_invite_links` 表补充 `lifetime_days` 列，旧链接保留原来的 7 天期限。

创建者面板重发或取消时会检查邀请版本。如果其他页面已修改记录，账号服务会返回 `409 INVITE_CHANGED`，请核对刷新后的邀请再决定。首次升级会在 `team_invites` 增加可空的 `nonce` 列，用于区分同一邮箱先后创建的本机邀请。已有邀请仍可使用。旧客户端不提交版本时沿用原有处理方式，建议同步更新前端和所有账号服务实例。

未配置 SMTP 时，新邀请沿用原有的本机加入流程，待注册的邀请没有邮件链接和到期时间。停用 SMTP 不会让已发出的链接自动失效。如需提前作废，请由创建者取消邀请。

本地运行 `cd apps/api && uv run pytest -q tests/test_invite_mail.py`。测试仅启动回环 SMTP 接收器，不投递公网邮件。

## 成员离队后重新加入

同一账号每次加入团队都会取得新的成员编号。成员被移除或自行退出后再次加入，之前打开的页面不能用旧编号调整其资产发布权限、移除成员、确认退出、设置钱包额度或授予剧集权限。遇到 `409 MEMBERSHIP_CHANGED` 时，刷新成员列表或账单后重新核对。剧集草稿可先[移除失效授权](images/team-membership.png)，确认当前成员后再勾选。成员一直在队时，调整发布权限或额度不会更换编号。

首次升级会给 `team_members` 表增加可空的 `nonce` 列。原成员自动获得稳定编号，保留已有权限、额度和消费历史。请升级全部账号服务实例和客户端，关闭旧页面后重新打开。旧客户端省略编号时仍按用户 ID 处理，旧服务也无法执行这项检查。混用旧版本时，修改前请重新读取并核对成员身份。

接入方可从团队详情或钱包账单的 `members` 读取 `membership_id`。修改发布权限及额度时，在请求体中带上编辑时读取的编号。新建或修改剧集时，在每个 `grants` 条目中附上对应编号。移除成员和退出时使用 `DELETE /api/account/teams/{team_id}/members/{user_id}/{membership_id}`。发生冲突后请由操作者重新确认，避免用新编号自动重试旧请求。

## 团队钱包

团队创建者先通过已有渠道给自己的帧外账号充值，再到「团队 → 成员管理 → 团队钱包」把个人可用余额转给团队。转入需要二次确认，不支持转回个人账户。服务端使用同一个请求编号防止重复入账。网络异常时请先刷新账单核对流水。在原确认界面重试同一笔转入会沿用请求编号。核对前请勿另建转入请求。

- 只有创建者能转入资金、调整成员累计额度和查看全员消费。成员起始额度为 0，额度包含历史消费和未结算预扣。设置额度不会占用团队余额，实际调用还要检查团队可用余额。创建者本人只受团队余额限制。成员退出或被移除后额度清零，历史消费和进行中的预扣保留。
- 在团队项目的「API 设置 → 帧外账号」选择个人余额或团队钱包。选择随项目和账号保存。默认使用个人余额，使用自备 Key 的调用保持原样。选用团队钱包时，图片、视频、导演、台词配音和试听按原有价格预扣。余额或额度不足会停止调用，不会自动改扣个人余额。视频出片后仅结算一次，失败释放预扣。
- 团队钱包只接受登录会话。服务端按会话校验成员身份、权限和限额。项目编号和标题由客户端随请求提供，用于分组记账，不用于鉴权。创建者能查看各成员及其项目的累计消费和最近 50 笔流水。普通成员只能看自己的消费与团队可用余额。
- 团队调用使用独立的 `/api/ai/team`、`/api/voice/team` 和桌面端 `/api/tasks/team`，预扣使用内网 `/holds/team`。旧服务不支持这些路径时会拒绝请求。请先升级服务，再核对团队流水。确需个人支付时，在项目设置中手动换回个人余额或自备 Key。桌面重启后，用提交任务时的账号打开原项目会恢复排队任务，已提交的视频只继续查询。
- 同一批次更改付款来源时，模板和多模型对比会在下一步提交前暂停。已提交的请求可能继续执行。桌面端旧版本遗留的排队记录若缺少付款来源，会停止并提示重新确认。个人排队任务需提供提交时的原始凭据，不会自动改用另一把密钥。已取得视频任务号的任务仅查询原任务。
- 请同步更新账号后端、应用服务和客户端。首次启动会新建 `team_entries` 和 `team_allowances` 两张表，继续使用原来的个人流水和预扣表。备份与恢复应覆盖同一时刻的完整数据库。无需新增支付渠道或支付密钥。

[查看钱包与项目账单](images/team-wallet.png) · [查看项目付款来源设置](images/team-wallet-project.png)
