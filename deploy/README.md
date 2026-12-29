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

然后运行：

```bash
docker compose --env-file deploy/.env config --quiet
docker compose --env-file deploy/.env up -d --build
docker compose --env-file deploy/.env ps
docker compose --env-file deploy/.env logs --tail=100 caddy app api
```

域名解析和 80/443 入站正确后，Caddy 会申请证书并自动续期。证书保存在 `caddy_data` 卷，账号数据在 `db_data` 卷，未启用对象存储时团队图片在 `media` 卷；日常停止或更新不要使用 `down -v` 删除这些卷。

镜像构建需要访问 Node、Python 基础镜像仓库与 npm、PyPI 包索引。如果服务器无法访问这些源，可以在能联网的机器构建同架构镜像，再传到服务器；不要直接使用来源不明的镜像代理。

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
- 每条分享包含一个 MP4（最大 250 MiB），最多 12 张分镜和 8 张角色图（每张最大 2 MiB）。只有 `POST /api/account/shares` 放宽到 300 MiB。额外反向代理也应允许该大小和足够的上传时间。临时文件用 API 的 `TMPDIR`，请按并发上传数留足磁盘空间。
- 反向代理需将 `/s/` 转发给应用，透传 Range、HEAD 和 206 响应，禁用缓存，并避免把链接写入访问日志或分析系统。播放页只依赖本站，视频和图片每次请求均检查撤回状态。撤回后新请求返回 404，后台尝试删除对应的私有文件。清理失败时可按服务日志中的对象路径手动清理。已下载、正在传输或已缓冲的内容无法收回。
- 验收时从未登录的手机打开链接、播放并拖动进度条。撤回后刷新播放页，应显示链接无效，原视频地址的新分段请求也应被拒绝。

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

## 企业账号登录（可选）

支持任何符合 OpenID Connect 的身份提供方（授权码 + PKCE）。

1. 在身份提供方新建一个 Web 应用，回调地址填 `https://你的域名/api/account/oidc/callback`，授权范围要包含 `openid email profile`。
2. 在 `deploy/.env` 填 `FRAMEOUT_OIDC_ISSUER`（签发方地址，帧外会读它的 `/.well-known/openid-configuration`）、`FRAMEOUT_OIDC_CLIENT_ID`、`FRAMEOUT_OIDC_CLIENT_SECRET`；可选 `FRAMEOUT_OIDC_NAME`（按钮上的名字）和 `FRAMEOUT_OIDC_ONLY=1`（关掉邮箱密码注册）。
3. 重新执行 `up -d`。登录框会出现「用企业账号登录」。

第一次登录时按邮箱建账号；身份提供方标明邮箱已验证时，会关联到同邮箱的已有账号。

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

## 发布后验收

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
