# 交换礼物

一个简单、公平的匿名礼物交换网站：昵称 + 密码注册登录，填写收件信息，实时倒计时，到点自动完成“不送自己、不互送”的完全随机洗牌；开奖后每人只能看到自己唯一送礼对象的收件信息，并可提交/查看快递单号与物流进度。带独立管理后台。

- **界面**：简洁的浅色工具型界面，无插画、邮票、封蜡、节日主题或装饰字体；系统字体、白底浅灰、单一蓝色强调色。
- **数据库**：使用**外部 MySQL 服务器**；所有连接信息都在 [`config/app.json`](config/app.json) 的 `database` 中配置。Docker Compose 只部署应用，不启动数据库。
- **技术栈**：React 19 + TypeScript + Vite；Node.js 24 + Express；MySQL 8.0+/9.x（兼容 MariaDB 11.4）；Docker Compose。

![首页预览](docs/screenshots/landing-desktop.png)

更多截图：[用户控制台 · 已开奖](docs/screenshots/dashboard-drawn.png) · [物流进度 · 送礼人](docs/screenshots/tracking-outgoing.png) · [物流进度 · 收礼人](docs/screenshots/tracking-incoming.png) · [管理后台 · 已开奖](docs/screenshots/admin-dashboard-drawn.png) · [人数不足](docs/screenshots/admin-blocked.png) · [全部截图](docs/screenshots/)

## 立即打开（本机预览）

当前这台机器没有安装 Docker；应用已运行，并已连上**外部 MySQL**（`192.168.31.65:3306` 的 `gift_exchange` 库，专用账号 `gift_exchange`）：

- 前台：<http://localhost:8080>
- 管理后台：<http://localhost:8080/admin/login>
- 管理员用户名：`admin`
- 管理员密码：`Admin#2026!`（在 [config/app.json](config/app.json) 中修改）
- 数据库连接：`192.168.31.65:3306` / 库 `gift_exchange` / 用户 `gift_exchange` / TLS 加密连接（该服务器使用自签证书，`sslRejectUnauthorized` 为 `false`）。root 只用于初始化建库建账号，**没有写入项目配置**。

启动 / 停止本机预览（双击或在项目根目录运行）：

```powershell
.\scripts\local-start.cmd    # 启动（电脑重启或退出后可用）
.\scripts\local-stop.cmd     # 停止
```

说明：

- 本机应用只监听 `127.0.0.1:8080`，不会暴露到局域网；数据库连接由 `config/app.json` 的 `database` 决定，目前指向外部 MySQL `192.168.31.65:3306`。
- `.local\` 只放本机运行日志、PID 与临时文件（已忽略，不进入 Git / Docker 镜像）。
- 如果修改了 `config/app.json`，请先 `local-stop.cmd` 再 `local-start.cmd`，让应用重新读取配置。
- 本机预览与 Docker 部署使用同一份应用代码和同一份 `config/app.json`，都连接该外部数据库。

## 功能

- **注册 / 登录 / 退出**：昵称 + 密码；昵称归一化去重；scrypt 加盐哈希密码；用户与管理员会话相互独立。
- **收件信息**：截止前填写/更新自己的收件人姓名、手机号、地址；三项 PII 使用 AES-256-GCM 逐字段加密存储。
- **可配置截止时间与倒计时**：后台按活动时区设置或延长截止时间；首页、用户端、后台实时倒计时，由服务端时间校准。
- **到点自动完全洗牌**：服务端调度器自动开奖；服务重启后补做；数据库行锁 + 事务保证只开奖一次。
  - 每位合格参与者恰好送出 1 份、收到 1 份；
  - 不送自己；
  - 不互送（不存在 A→B 且 B→A）；
  - 在所有合法的完全洗牌中均匀随机抽样。
- **严格的信息隔离**：开奖后普通用户只看到自己唯一送礼对象的昵称、收件人姓名、手机号、地址；未填写收件信息者不进入抽签，也看不到任何人的信息。
- **快递单号与物流进度（开奖后）**：送礼人在查看收件地址后，填写快递公司 + 快递单号提交；收礼人自动（页面轮询）看到同一个单号与物流状态/轨迹，但**看不到送礼人身份**；送礼人也能查看自己寄出包裹的进度。支持“刷新物流”，服务端有冷却并缓存快照，不会每次页面轮询都打外部接口。物流提供方见 [`tracking` 配置](#2-修改配置文件)：默认使用快递100 公共查询（免 key、尽力而为），也可切换为官方实时查询 API（`customer` + `key`）。
- **管理后台**：统计、截止时间设置、立即开奖（仅到点后可用）、参与者列表、完整配对结果、操作日志；**后台不展示/不返回**收件姓名、电话、地址。
- **服务器时间**：后台右上角单独显示“服务器时间”卡片（`data-testid="admin-server-time"`），按活动时区显示完整日期与时分秒，并基于每次接口返回的 `serverTime` 校准后每秒跳动；浏览器本机时钟不准也不会影响该显示。
- **重新开始倒计时（新一轮）**：后台截止时间卡片新增「重新开始倒计时」：选择 1 分钟–7 天的时长并二次确认后，清除当前轮次配对结果、快递单号与开奖状态，恢复为未开奖、重新开放注册并开始新的倒计时；保留账号、登录状态、已填写的收件信息与历史操作日志。**已开奖后也可使用**（重复测试 / 开启新一轮的入口），到新截止时间会重新自动开奖。截图：[确认重新开始](docs/screenshots/admin-restart-confirm.png)。
- **安全**：HttpOnly + SameSite Cookie、会话令牌哈希入库、CSRF 请求头校验、严格 CSP、登录限流、管理员凭据轮换后旧会话失效。

> 物流进度展示：送礼人/收礼人在 `已开奖` 后会在用户控制台看到“寄出礼物 · 快递单号”和“我收到的礼物 · 物流进度”卡片。完整字段、校验与隐私规则见 [docs/API.md 的“快递单号与物流进度”](docs/API.md)。

## 交换规则

1. **合格参与者**：已注册，并且在截止时间前保存了完整收件信息的普通用户；未填收件信息者不进入抽签。
2. 截止时间到达即锁定收件信息；迟到提交会被拒绝。
3. 到点时合格人数 **≥ 3 人**：约 1 秒内自动洗牌，每人送出 1 份、收到 1 份，不送自己、不互送，结果均匀随机。
4. 到点时合格人数 **不足 3 人**：不开奖、不产生分配，状态为“人数不足”；管理员可将截止时间改到未来继续收集。
5. 开奖后当前轮次结果锁定，不提供对同一轮重新洗牌；新用户注册关闭，已有用户仍可登录查看结果。管理员可在后台用「重新开始倒计时」开启新一轮（清除上一轮配对结果与快递单号，保留账号与收件信息，重新计时并开放注册）；也可按[开始新一轮](#备份恢复与开始新一轮)重建数据库做完全清空。

> 为什么至少 3 人？3 人可形成 `A→B→C→A`；2 人时唯一不送自己的方案必然互送。算法见 [`server/src/shuffle.ts`](server/src/shuffle.ts)：用 CSPRNG 的 Fisher–Yates 产生随机排列并拒绝采样，只接受无自送、无 2-循环的排列；写入后还在事务中回读验证，失败则整笔回滚。

## Docker 部署（外部 MySQL）

### 架构

- `docker compose` 只启动 **app** 一个容器（监听宿主机 `APP_PORT`，默认 `8080`）；**没有 MySQL 容器**。
- 应用启动时读取 [`config/app.json`](config/app.json) 中的 `database`，连接外部 MySQL 并自动执行数据库迁移（建表/加列）。
- 外部 MySQL 可以是云数据库（RDS / 阿里云 / 腾讯云等）、独立服务器，或 Docker 宿主机上单独运行的 MySQL。
- **镜像不包含 `config/app.json`**：该文件被 `.gitignore` 与 `.dockerignore` 排除，含数据库密码、管理员密码与 `encryptionKey`，只在运行时由 `compose.yaml` 以只读卷挂载（`./config:/app/config:ro`）。这样 GitHub Actions 可以从干净仓库构建，也不会把密钥烘焙进镜像层。

### 1. 准备外部 MySQL

MySQL 8.0+ 推荐（已在外部 MySQL 9.7.0 + TLS 及 MariaDB 11.4 上验证）。在外部 MySQL 上执行：

```sql
CREATE DATABASE gift_exchange CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'gift_exchange'@'%' IDENTIFIED BY '替换为强密码';
GRANT ALL PRIVILEGES ON gift_exchange.* TO 'gift_exchange'@'%';
FLUSH PRIVILEGES;
```

要求：

- 应用容器所在机器能够通过网络访问该 MySQL 的 `host:port`（放行安全组 / 防火墙）；
- 账号对目标库有建表、修改表、读写权限（上面的 `GRANT ALL PRIVILEGES ON gift_exchange.*` 已包含；应用用 `GET_LOCK` 做迁移互斥，不需要额外全局权限）；
- 若使用 MySQL 8 默认认证插件 `caching_sha2_password`，可正常连接；
- 字符集请使用 `utf8mb4`；应用默认按 UTC 写入时间。

### 2. 修改配置文件

编辑 [`config/app.json`](config/app.json)：

> `config/app.json` 不进入 Git，也不会被 `docker build` 打进镜像。使用 Docker Compose 时它在宿主机 `./config` 目录并通过只读卷挂载；若直接用 `docker run`，必须用 `-v "$PWD/config:/app/config:ro"` 提供该文件（见下文 GitHub Actions 一节）。

```json
{
  "timezone": "Asia/Shanghai",
  "initialDeadlineAt": "2026-12-25T20:00:00+08:00",
  "database": {
    "host": "mysql.example.com",
    "port": 3306,
    "name": "gift_exchange",
    "user": "gift_exchange",
    "password": "替换为数据库密码",
    "ssl": false,
    "sslRejectUnauthorized": true,
    "connectionLimit": 10
  },
  "tracking": {
    "provider": "kuaidi100_public",
    "customer": "",
    "key": "",
    "timeoutMs": 8000,
    "refreshCooldownSeconds": 20
  },
  "admin": {
    "username": "admin",
    "password": "替换为强管理员密码"
  },
  "encryptionKey": "替换为 openssl rand -base64 32 的输出"
}
```

> 当前仓库的 [`config/app.json`](config/app.json) 已经连接到外部 MySQL `192.168.31.65:3306` 的 `gift_exchange` 库（专用用户 `gift_exchange`，不是 root）。如果 Docker 应用容器也能访问这个局域网地址，可直接部署；否则把 `database.host`/端口改成容器可访问的地址。如果 MySQL 就跑在 Docker 宿主机上，`host` 可填 `host.docker.internal`（Compose 已添加 host-gateway 映射；需确保 MySQL 监听/授权允许该连接）。
>
> 当前外部 MySQL 启用了 TLS，但使用自签证书，所以配置是 `"ssl": true, "sslRejectUnauthorized": false`：连接内容加密，但不校验服务器证书。如果换成有受信任证书的 MySQL，请把 `sslRejectUnauthorized` 设为 `true`；如果服务器不支持 TLS，设 `"ssl": false`（MySQL 8/9 默认 `caching_sha2_password` 在非 TLS 环境可能还需要额外允许公钥获取，推荐优先用 TLS）。

其他配置：

- `timezone`：活动 IANA 时区，后台日期时间输入与页面展示均按它解释。
- `initialDeadlineAt`：只在全新数据库首次启动、且该时间仍在未来时生效；之后以后台设置为准；可为 `null`。
- `admin.username` / `admin.password`：管理员后台登录凭据，按需求明文写在配置文件中；默认演示值为 `admin` / `Admin#2026!`，上线前必须修改。
- `encryptionKey`：Base64 编码的 32 字节密钥，用于加密收件信息；可用 `openssl rand -base64 32` 生成。**开奖前丢失或更换会导致已有收件信息无法解密**。
- `database.*`：外部 MySQL 连接；`host`、`port`、`name`、`user`、`password`、`ssl`、`sslRejectUnauthorized`（默认 `true`）、`connectionLimit`（1–50，默认 10）。应用启动时自动执行 `migrations/` 下的迁移建表。
- `tracking`：开奖后的快递单号 / 物流进度查询配置（整块可省略，省略时等同于 `provider: "none"`）：
  - `provider`: `"kuaidi100_public"`（当前配置；快递100 公共 Web 查询，**免 key、免注册，尽力而为**，公共接口可能限流或对未揽收/测试单号返回“查无结果”）、`"kuaidi100"`（快递100 **官方实时查询 API**，需填写 `customer` 和 `key`，适合正式环境）、`"none"`（只保存并展示单号，不查进度）。
  - `customer` / `key`: 官方 `kuaidi100` 提供方的账号与密钥；使用 `kuaidi100_public` 时留空即可，**不要**把官方 key 提交到公共仓库。
  - `timeoutMs`: 单次外部查询超时，1000–20000，默认 8000。
  - `refreshCooldownSeconds`: 同一运单两次自动查询的最小间隔，5–3600，默认 20；`POST /api/me/tracking/refresh` 也会遵循它。
  - 外部查询失败或超时不会影响单号保存与收礼人查看；错误写入进度说明，恢复后点击“刷新物流”即可。

### 3. 检查 `.env`

[`.env`](.env) 只放运行参数，不含数据库连接信息：

| 变量 | 说明 |
| --- | --- |
| `APP_PORT` | 宿主机映射端口，默认 `8080`。 |
| `HOST` | 本机直接运行时的监听地址（默认 `127.0.0.1`）；Docker Compose 会显式覆盖为 `0.0.0.0`。 |
| `COOKIE_SECURE` | 纯 HTTP 部署为 `false`；通过 HTTPS 访问时改为 `true`。 |
| `TRUST_PROXY` | 位于反向代理后时设置，例如单层代理填 `1`；直连保持注释/为空。 |
| `AUTH_RATE_LIMIT_MAX` | 普通用户登录/注册每 IP 每 10 分钟最大请求数，默认 `80`。 |
| `ADMIN_AUTH_RATE_LIMIT_MAX` | 管理员登录每 IP 每 10 分钟最大请求数，默认 `30`。 |

### 4. 启动

在项目根目录执行：

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f app
```

只构建/启动应用容器。启动日志会显示外部 MySQL 目标（不含密码），例如：

```text
[boot] waiting for external MySQL at mysql.example.com:3306/gift_exchange...
[migrate] applied 001_init.sql
[migrate] applied 002_admin_credential_binding.sql
[migrate] applied 003_shipment_tracking.sql
[boot] 交换礼物已启动 · http://0.0.0.0:3000 · db=mysql.example.com:3306/gift_exchange ...
```

应用首次连接数据库最多重试约 60 秒；若连不上，会输出失败原因并退出（容器重启后重试）。常见问题：地址填成 `127.0.0.1`（容器内不是宿主机）、MySQL 未放行远程连接、账号密码/库名错误、外部安全组未放行。确认方法：`docker compose logs app`；修正 `config/app.json` 后 `docker compose up -d`（或 `docker compose restart app`）。

启动成功后访问：

- 前台：<http://localhost:8080>
- 后台：<http://localhost:8080/admin/login>
- 健康检查：<http://localhost:8080/api/health>（`{"status":"ok","database":"up"}` 表示应用与外部数据库均正常）

首次使用：管理员登录后台 → 设置截止时间 → 参与者自行注册并在截止前填写收件信息 → 到点自动开奖 → 参与者登录查看自己的送礼对象。

开奖后：送礼人按收件地址寄出礼物 → 在自己的页面填写快递公司与快递单号 → 收礼人在自己的页面看到单号、状态和物流轨迹。

### 5. 停止与更新

```bash
docker compose stop
docker compose down
docker compose up -d --build   # 更新代码/配置后重建并重启
docker compose logs -f app
```

`docker compose down` 只删除应用容器；**外部 MySQL 数据不受影响**。修改 `config/app.json` 后需要 `docker compose up -d` 或 `docker compose restart app` 生效。

## GitHub Actions 打包 Docker 镜像

仓库内置 [`.github/workflows/docker-image.yml`](.github/workflows/docker-image.yml)，无需本机安装 Docker，在 GitHub 上即可构建并下载镜像文件。

### 触发条件与流程

- `push` 到 `master`、推送 `v*` 标签、向 `master` 发起的 Pull Request，以及 Actions 页面手动 `Run workflow`（`workflow_dispatch`）都会触发。
- **verify**：Node 24 → `npm ci` → `npm run typecheck` → `npm run test:unit`（19 项单元测试）。失败则不会构建镜像。
- **image**：用 Buildx 构建 `linux/amd64` 镜像（`gift-exchange:latest`），并做两项检查：确认镜像内没有 `/app/config/app.json`、确认 Node 可用。
- **下载用的镜像文件**：`docker save | gzip` 导出 `gift-exchange-image-amd64.tar.gz`，连同 `SHA256SUMS.txt`、`README.txt` 上传为 artifact（GitHub Actions 页面底部 **Artifacts**），保留 30 天。artifact 名称：`gift-exchange-image-amd64-<7 位 commit>`。
- **GHCR 推送**：非 PR 的 `master` / `v*` 构建会用 `GITHUB_TOKEN` 推送 `ghcr.io/grasste/christmas:latest` 与 `:sha-<7 位 commit>`；Pull Request 只构建、上传 artifact，不推送。workflow 已在 `image` job 声明 `contents: read` + `packages: write`；若仓库 Actions 设置开启了权限限制，请到 Settings → Actions → General → Workflow permissions 允许写入，或直接使用 artifact 文件，不依赖 GHCR。本次已成功推送 `latest` 与 `sha-9567408`，package 当前可匿名拉取。
- 运行 `verify`、构建、导出和上传都在 GitHub-hosted `ubuntu-latest` 上完成；workflow 不访问线上数据库，也不需要任何项目密钥（`GITHUB_TOKEN` 由 Actions 自动提供）。

第一次成功运行：[Build Docker image #50785405198](https://github.com/GrassTE/christmas/actions/runs/50785405198)（commit `9567408`，2026-12-21 18:59 +08 完成，`verify` 与 `image` 两个 job 全部绿色）。下载到的 artifact 为 `gift-exchange-image-amd64-9567408`（zip 约 67.79 MiB），内含 `gift-exchange-image-amd64.tar.gz`（71,061,544 字节）、`SHA256SUMS.txt`、`README.txt`；SHA-256 `0a7a5d0f…2d3cf2` 校验通过。检查镜像 tar：`gift-exchange:latest`、10 层、`User=1000:1000`、`ExposedPorts=3000/tcp`、`HOST=0.0.0.0`，且层中没有 `app/config/app.json`。

### 从 artifact 加载并运行镜像

1. 打开 GitHub 仓库 → **Actions** → **Build Docker image** → 选择对应运行 → 页面底部 **Artifacts** 下载并解压 `gift-exchange-image-amd64-<sha>`。
2. 加载镜像（`gift-exchange:latest`）：

   ```bash
   gzip -dc gift-exchange-image-amd64.tar.gz | docker load
   # 或先校验：sha256sum -c SHA256SUMS.txt
   ```

3. 部署机准备 `config/app.json`（数据库、管理员、`encryptionKey` 等配置），然后挂载配置目录运行：

   ```bash
   docker run -d --name gift-exchange --restart unless-stopped \
     -p 8080:3000 \
     -v "$PWD/config:/app/config:ro" \
     gift-exchange:latest
   ```

   镜像已内置 `HOST=0.0.0.0`、`PORT=3000`、`NODE_ENV=production`、`APP_CONFIG_PATH=/app/config/app.json`、`MIGRATIONS_DIR=/app/migrations`、`STATIC_DIR=/app/dist/web`；HTTPS/反向代理时另加 `-e COOKIE_SECURE=true -e TRUST_PROXY=1`。

4. 或者使用仓库里的 `compose.yaml`（已配置 config 挂载、healthcheck、`host.docker.internal` 等）：`docker compose up -d --no-build`。镜像名需为 `gift-exchange:latest`（加载的 tar 即此 tag）。若数据库跑在宿主机 Docker 上，`database.host` 用 `host.docker.internal` 或局域网 IP；宿主机的 `127.0.0.1` 在容器内不可用（`docker run` 无需 `extra_hosts` 时请直接用局域网 IP）。
5. 也可直接使用 GHCR：`docker pull ghcr.io/grasste/christmas:latest`（私有 package 需先 `docker login ghcr.io`；public 可直接拉取）。
6. 工作流按 `linux/amd64` 构建；如目标机器是 ARM64，把 workflow 的 `platforms` 改为 `linux/arm64`（或同时构建多架构并推送 GHCR，再按需导出单架构 tar）。

> 本地构建机没有 Docker 引擎，所以无法在本地执行 `docker build`；workflow 已用 `actionlint 1.7.12` 校验通过。另以与 Dockerfile 相同的文件集（**不含 config**、不跑测试）做了干净目录 `npm ci` → `npm run build`，并仅用生产依赖启动模拟运行时，`/api/health`、首页与静态 JS 均正常。真正的镜像构建由 GitHub Actions 完成。

## HTTPS 与反向代理

生产环境建议通过 Caddy / Nginx 终止 TLS，反代到 `127.0.0.1:${APP_PORT}`。Caddy 示例：

```caddyfile
gifts.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

然后在 [`.env`](.env) 设置：

```dotenv
COOKIE_SECURE=true
TRUST_PROXY=1
```

并执行 `docker compose up -d`。`COOKIE_SECURE=true` 会启用仅 HTTPS Cookie、HSTS 与 CSP 的 `upgrade-insecure-requests`；请确保通过 HTTPS 访问，否则无法保持登录态。若用 Nginx，请传递 `Host`、`X-Real-IP`、`X-Forwarded-For`、`X-Forwarded-Proto`。直连（无代理）时不要设置 `TRUST_PROXY`，避免伪造头。

## 上线前检查清单

1. 修改 [`config/app.json`](config/app.json) 的 `database` 为真实外部 MySQL，并用独立强密码。
2. 修改管理员用户名/密码（默认 `admin` / `Admin#2026!` 仅供本地演示）。
3. 重新生成 `encryptionKey`：`openssl rand -base64 32`（务必在收集收件信息之前）。
4. 按实际域名设置 `timezone`、`initialDeadlineAt`；在后台核对截止时间。
5. 启用 HTTPS，设置 `COOKIE_SECURE=true`、`TRUST_PROXY=1`。
6. 外部 MySQL 仅对必要来源开放；限制访问权限，启用备份与 TLS（`database.ssl: true`）。
7. 保护 `config/app.json`（含数据库密码、管理员密码、加密密钥）：例如 `chmod 600 config/app.json .env`，不要提交到公共仓库。
8. 不要把应用端口直接暴露给不可信网络；不要将外部 MySQL 端口暴露给公网。
9. 若要可靠的物流进度，建议将 `tracking.provider` 改为官方 `"kuaidi100"` 并填写实时查询账号 `customer` / `key`；公共查询接口只适合演示和轻量使用。

## 数据、安全与公平性

| 数据 | 存储 / 保护 |
| --- | --- |
| 用户密码 | scrypt（N=32768, r=8, p=1, 64 字节，16 字节随机盐），不可逆哈希；恒定时间比较。 |
| 管理员密码 | 仅存在 `config/app.json`，不写入数据库；恒定时间比较；管理员会话绑定当前凭据哈希，修改密码并重启后旧会话立即失效。 |
| 收件人姓名 / 手机号 / 地址 | AES-256-GCM 逐字段加密；随机 96-bit IV、128-bit 认证标签；AAD 绑定用户 id 与字段名（换行/换列/换人即解密失败）。数据库只有 `v1.*` 密文。 |
| 登录会话 | 256-bit 随机不透明令牌放 HttpOnly、SameSite=Lax Cookie（HTTPS 下加 Secure）；数据库只存 SHA-256 哈希；用户会话 7 天、管理员会话 12 小时；均可在服务端失效。 |
| 配对结果 | `assignments(giver_user_id 主键, recipient_user_id 唯一)`：每人只送出一份、每人只收到一份；事务内回读验证无自送/无互送。 |
| 快递单号 / 物流进度 | `shipments(giver_user_id 主键)`：每个送礼人一条当前运单，保存快递公司、单号、提交/更新时间、进度快照（状态、事件、查询时间、错误信息）；不保存第三方返回的原始完整报文，只保留事件时间/描述/地点。 |
| 操作日志 | 仅记录时间、操作者、截止时间/开奖人数等摘要，不含收件信息。 |
| 昵称 | 不加密（登录、展示接收对象、后台管理需要）；管理员与抽中它的那一位送礼人可见。 |

- 普通用户与管理员使用独立 Cookie；管理员会话不能访问用户接口，反之亦然。
- `/api/me` 仅按当前会话用户查询；普通用户接口没有任何按用户 id 读取他人收件信息或名单的入口。
- 开奖后只从 `assignments` 中取 `giver_user_id = 当前用户` 的唯一记录，并只解密该收件人的信息。
- 管理员接口不查询、不返回任何收件信息密文或明文；后台页面没有查看地址的入口。
- 快递单号仅对**送礼人本人**（`tracking.outgoing`）与**该运单的收礼人**（`tracking.incoming`）可见；其他用户与管理员概览接口都看不到。`tracking.incoming` 不包含送礼人昵称、用户 id 或任何身份字段。
- 物流查询由**服务端**发给快递100，只传快递公司代码与单号，不传昵称、收件地址等 PII；页面本身仍不直接请求任何外部资源（CSP 保持 `default-src 'self'`）。
- 送礼人修改快递公司/单号后旧进度会被清空并重新查询；收礼人只能看到最新单号。每一运单受 `refreshCooldownSeconds` 冷却保护，避免页面轮询放大外部请求。
- API 响应 `Cache-Control: no-store`；无 CORS、无外部资源请求（前端全部同源静态资源）；CSP 为 `default-src 'self'` 等严格策略，HTTPS 下启用 HSTS。
- 所有写请求要求 `X-Requested-With: gift-exchange`（自定义头，叠加 SameSite Cookie 防 CSRF）；登录/注册按 IP 限流（内存固定窗口，单实例部署）。
- 限流位于进程内存，适合单个应用容器的部署；即使误部署多实例，`exchange_state` 行锁事务也保证只开奖一次。

**边界**：这是应用层加密 + 运维可信架构；能同时读取外部数据库和 `config/app.json` 的运维人员理论上可解密。管理员可看到昵称、填写状态与配对映射（用于运营与核对），但不含收件信息与快递单号。无邮箱验证、无找回密码；不开放同一轮内复洗（管理员「重新开始倒计时」会清除上一轮配对与快递单号、写入审计日志并开启新一轮，保留账号与收件信息）；权限/多管理员管理未做。物流进度依赖第三方接口，可能延迟/限流；不提供快递公司改派、多包裹或手机号后四位查询。

## 备份、恢复与开始新一轮

### 备份

需要备份两样东西：**外部 MySQL 数据库** + **`config/app.json`（尤其是 `encryptionKey`）**。

```bash
mysqldump -h <database.host> -P <port> -u <database.user> -p \
  --single-transaction --routines --triggers <database.name> > gift-exchange-backup.sql
```

若使用云数据库，按其控制台备份功能操作。只恢复数据库而没有原 `encryptionKey`，旧收件信息无法解密。

### 恢复

```bash
mysql -h <database.host> -P <port> -u <database.user> -p <database.name> < gift-exchange-backup.sql
docker compose up -d
```

保持 `config/app.json` 中 `encryptionKey` 与备份时一致。

### 开始新一轮

有两种方式：

**方式 A：保留账号与收件信息，重新开始倒计时（推荐用于再次测试）**

管理员后台 → 截止时间卡片 →「重新开始倒计时」→ 选择时长（1 分钟 / 5 分钟 / 10 分钟 / 30 分钟 / 1 小时 / 1 天 / 3 天 / 7 天）→ 在黄色确认区点「确认重新开始」。

- 会清除：当前轮次的配对结果（`assignments`）、已提交的快递单号与物流快照（`shipments`）、开奖时间（`drawn_at`）。
- 会保留：账号、登录状态、已填写的收件信息（参与者可在新截止前继续修改）、历史操作日志。
- 效果：状态恢复为未开奖，重新开放注册并开始新倒计时；到新截止时间后自动重新洗牌开奖。操作写入 `countdown_restarted` 审计日志；被清除的上一轮结果与单号无法恢复。

**方式 B：完全清空（含账号、收件信息、日志、物流）**

在外部 MySQL 上重建空库（或改用一个新的空数据库名并同步修改 `config/app.json`）：

```sql
DROP DATABASE gift_exchange;
CREATE DATABASE gift_exchange CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON gift_exchange.* TO 'gift_exchange'@'%';
FLUSH PRIVILEGES;
```

然后重启应用（`docker compose up -d` / `docker compose restart app`）。应用会自动重新建表并根据 `initialDeadlineAt`（若仍在未来）初始化截止时间；否则登录后台重新设置。**该操作会删除全部账号、收件信息、配对与日志，请先备份。**

本机预览与 Docker 共用同一个外部库；完全清空时同样在外部 MySQL 上重建空库，然后 `scripts\local-stop.cmd` → `scripts\local-start.cmd`（或重启 Docker 应用）。如果只想重新计时测试，直接使用后台的「重新开始倒计时」即可，无需清库或重启。

## 本地开发与测试

要求：Node.js ≥ 22（本机验证 24.13）、npm、一个外部 MySQL 8.0+ / 9.x（或 MariaDB 11.4）数据库。

```bash
npm install
# 编辑 config/app.json 的 database 指向你的外部 MySQL
npm run dev:server   # 后端 API：http://127.0.0.1:3000（自动迁移）
npm run dev:web      # 前端 Vite：http://127.0.0.1:5173（/api 代理到 3000）
```

生产模式本机运行（同样读取 `config/app.json` 的外部 MySQL）：

```bash
npm run build
npm start            # http://127.0.0.1:3000（读取 .env 的 PORT/HOST 等）
```

> `scripts\local-start.ps1` 是这台没有 Docker 的机器使用的本机启动脚本：读取 `config/app.json` 的 `database` 直接连接外部 MySQL（当前即 `192.168.31.65`），并启动构建后的应用到 `127.0.0.1:8080`。若 `database.host` 是 `127.0.0.1:3306` 且 `.local\mariadb` 存在，它也会兼容管理本机便携 MariaDB；当前已不再使用该模式。

### 测试

```bash
npm run test:unit    # 19 项单元测试：外部 MySQL / tracking 配置校验、洗牌、字段校验、物流输入与响应归一化、官方签名、scrypt、AES-GCM、限流、迁移等
npm run test:api     # 17 项接口集成测试（需要专用测试库）
```

接口测试会清空所连接库中的业务表，务必用独立测试库（建议 `gift_exchange_test`，先建空库并授权给测试账号）。连接当前外部 MySQL（TLS）时可这样运行：

```powershell
$env:TEST_DB_HOST='192.168.31.65'; $env:TEST_DB_PORT='3306'
$env:TEST_DB_USER='gift_exchange'; $env:TEST_DB_PASSWORD='***'; $env:TEST_DB_NAME='gift_exchange_test'
$env:TEST_DB_SSL='true'; $env:TEST_DB_SSL_REJECT_UNAUTHORIZED='false'
npm run test:api
```

```bash
TEST_DB_HOST=192.168.31.65 TEST_DB_PORT=3306 TEST_DB_USER=gift_exchange TEST_DB_PASSWORD='***' TEST_DB_NAME=gift_exchange_test TEST_DB_SSL=true TEST_DB_SSL_REJECT_UNAUTHORIZED=false npm run test:api
```

未设置 `TEST_DB_NAME` 时，`npm test` 会自动跳过接口测试、只跑单元测试。测试覆盖：配置解析与外部数据库字段校验、认证/会话隔离、管理员凭据轮换、CSRF、收件信息加密、后台无 PII、截止锁定、人数不足与延长、自动开奖、完全洗牌、并发开奖、审计日志，以及快递单号的开奖前拒绝、开奖后提交/更新、收礼人可见、他人不可见、无送礼人身份泄露、进度快照读取与刷新等。

真实浏览器 E2E（Playwright + 系统 Microsoft Edge，真实前后端 + 外部 MySQL 测试库）结果见下方“交付验证”；截图见 [`docs/screenshots/`](docs/screenshots/)。

## 目录结构

```text
.
├── README.md
├── .github/
│   └── workflows/docker-image.yml # GitHub Actions：校验 → 构建镜像 → 导出 tar.gz artifact / GHCR
├── compose.yaml                 # 只部署 app；外部 MySQL 由 config/app.json 配置
├── Dockerfile                   # 多阶段构建：Vite/TS → 精简生产运行时；不包含 config（运行时挂载）
├── .dockerignore                # 排除 config/app.json、.env、.local、.github 等
├── .env / .env.example          # 运行参数（不含数据库连接）
├── config/
│   ├── app.json                 # 数据库(外部 MySQL)、管理员、时区、初始截止时间、加密密钥
│   └── app.example.json         # 模板（上线前替换全部演示值）
├── migrations/
│   ├── 001_init.sql
│   ├── 002_admin_credential_binding.sql
│   └── 003_shipment_tracking.sql
├── scripts/                     # 无 Docker 时的本机预览启动/停止脚本
├── .local/                      # 本机运行日志、PID 与临时文件（已忽略，不含数据库）
├── server/
│   ├── src/                     # Express API、认证、AES-GCM、洗牌、调度器、迁移、配置、tracking.ts（物流）
│   └── tests/                   # unit.test.ts / api.test.ts
├── web/
│   ├── index.html
│   ├── vite.config.ts
│   └── src/                     # 简洁 React SPA：首页、用户页（含 TrackingPanels 物流卡片）、管理后台、登录、404
├── docs/
│   ├── API.md                   # 接口契约、状态、错误码、data-testid 约定
│   └── screenshots/             # 最终界面截图
└── dist/                        # 构建产物
```

## 接口文档

完整 API 契约、状态枚举、错误码、数据形状与测试约定见 [`docs/API.md`](docs/API.md)。前端同源 Cookie 调用 `/api/*`，所有写请求带 `X-Requested-With: gift-exchange`。

## 交付验证

- `npm run typecheck`、`npm run build` 通过；
- `npm run test:unit`：**19 / 19 通过**（含物流输入校验、快递100 响应归一化/时间倒序/“查无结果”处理、公共/官方请求与 MD5 签名、超时与错误映射）；
- `npm run test:api`：**17 / 17 通过**（真实 MariaDB 11.4 与外部 MySQL 9.7.0 + TLS 均通过；非 mock；覆盖快递单号权限/隔离/进度快照，以及「重新开始倒计时」的清除、保留、审计与二次开奖）；
- 简化界面真实浏览器 E2E（Playwright + Microsoft Edge，真实前后端 + 测试库）：**11 / 11 通过**，0 失败 / 0 跳过 / 0 flaky（main 7 项 + blocked 1 项 + boundary 3 项；用时约 33s + 31s + 5s；本轮新增物流功能前运行）：
  - main：简化首页/倒计时/校验/CSP/无旧主题与装饰/1440 与 390 无横向溢出、3 小时设备时钟偏差仍由服务端校准、管理员错误密码与跨时区（浏览器 America/New_York、活动 Asia/Shanghai）设置截止时间、6 位用户注册/5 人保存与更新收件信息/数据库密文核验/后台统计 6-5-1 且无 PII、真实调度器到点自动开奖、逐用户只看到自己的唯一对象、未填者未参与提示、注册关闭/结果不可修改、复制地址与手机号；
  - blocked：2 位合格者到点不开奖、无分配、后台提示人数不足、通过后台 UI 延长截止恢复收集、第 3 人加入后自动开奖为合法 3-cycle；
  - boundary：匿名访问重定向、404、昵称裁剪/大小写重名、错误密码 aria-invalid、Cookie 属性、无 Web Storage 敏感信息、CSRF（`X-Requested-With: gift-exchange`）、退出登录、前后端字段校验、无效截止时间、截止前手动开奖被拒、管理员退出/路由保护；
  - 全程无 console error / pageerror / 失败请求 / CSP 违规 / 外链请求；截图为最终简化界面。
- **物流流程真实浏览器验证**（Playwright + Edge + 外部 MySQL `gift_exchange_test` + 应用 `tracking.provider=kuaidi100_public`）：4 位用户经真实 API 注册、填地址、到点自动开奖。收礼人先看到“送礼人还没有提交快递单号”；送礼人在 UI 选择顺丰、粘贴含空格的单号 `sf 1234 5678 90` 并提交，页面规范化为 `SF1234567890`，外部公共查询本次返回 **5 条物流轨迹、状态“已签收”**。收礼人**不刷新页面**，经 12 秒轮询拿到同一单号、状态与 5 条轨迹；页面正文与 `incoming` JSON 均不含送礼人昵称/用户 id。另向测试库写入 4 条确定性轨迹验证时间线：最新“已签收”排在首位，最旧“已揽收”在末尾；点击“刷新物流”返回 200 且保持同一状态；1440 与 390 宽度无横向溢出、无 console error。截图：[tracking-outgoing.png](docs/screenshots/tracking-outgoing.png) · [tracking-incoming.png](docs/screenshots/tracking-incoming.png) · [移动端](docs/screenshots/tracking-incoming-mobile.png)。
- **「重新开始倒计时」真实浏览器验证**（Playwright + Edge + 外部 MySQL `gift_exchange_test`，`tracking.provider=none`）：准备 4 位参与者已开奖、已有 4 组配对和 1 条快递单号的轮次；管理员登录后看到「重新开始倒计时」按钮与时长下拉（1 分钟–7 天）。点击后出现黄色确认区，明确“清除本轮配对结果和已提交的快递单号、保留账号/登录状态/已填写收件信息、旧日志保留”。点「取消」后仍为已开奖且 4 组配对不变；重新选择 5 分钟并「确认重新开始」后：阶段变为「征集中」、倒计时 `00 天 : 00 时 : 05 分 : 00 秒`、成功提示与审计日志 `重新开始倒计时` 出现；接口与数据库确认 `assignments=0`、`shipments=0`，`users=4`、`shipping_profiles=4` 保留；原送礼人的 `assignment`/`tracking` 清零、收件信息仍在且恢复可编辑、仍具抽签资格；390px 无横向溢出、无 console error。截图：[确认重新开始](docs/screenshots/admin-restart-confirm.png) · [重新开始后的后台](docs/screenshots/admin-countdown-restarted.png)。
- 物流公共接口对未揽收/测试单号可能返回“查无结果”；已做归一化：显示“暂无物流信息”与提示，而不是误报“已签收”或展示“查无结果”伪轨迹。要稳定的生产物流进度，请配置官方 `tracking.provider="kuaidi100"` + `customer`/`key`（官方实时查询 API：`https://poll.kuaidi100.com/poll/query.do`，参数与 MD5 签名已实现并单测）。
- `docker compose config --quiet`：通过（此前官方 Docker Compose 校验，生成配置仅含 `app` 服务、无数据库容器）；更新后的 Dockerfile 经 `hadolint 2.17.0`：**0 问题**；GitHub Actions workflow 经 `actionlint 1.7.12`：**0 问题**。
- **Docker 配置检查与 GitHub Actions 适配**：修正了原 Dockerfile 的 CI 阻塞点——原先 `COPY config ./config` 在 GitHub runner 上会因 `config/app.json` 被 Git 忽略而缺少文件，若本地构建又会把数据库/管理员密码与 `encryptionKey` 打进镜像。现改为不把 config 放进镜像、只创建 `/app/config` 挂载点（运行时由 compose 挂载 `./config:/app/config:ro`）；Dockerfile 增加 `HOST=0.0.0.0`；`.dockerignore` 新增 `config/app.json` 与 `.github`。当前工作树按 Dockerfile 相同文件集（**不含 config**、不含 tests）复制到空目录：`npm ci` → `npm run build` 通过（CSS 29.15 kB、JS 388.34 kB）→ 仅生产依赖 `npm ci --omit=dev` 启动模拟运行时 → `/api/health`、`/`、静态 JS 均 200。`.github/workflows/docker-image.yml` 会运行 typecheck + 19 项单测，构建 `linux/amd64`，校验镜像内不存在 `/app/config/app.json`，导出 `gift-exchange-image-amd64.tar.gz` artifact（另在 master/tags 推送 GHCR）；本机无 Docker 引擎，未在本地执行 `docker build`，真正构建由 GitHub Actions 完成。
- **GitHub Actions 已实际跑通并产出镜像**：[run #50785405198](https://github.com/GrassTE/christmas/actions/runs/50785405198) 为 `success`（`Typecheck and unit tests` + `Build image (linux/amd64) and export artifact` 全部步骤成功，含 Buildx、镜像内无 config 校验、导出、artifact 上传、GHCR 推送）。artifact `gift-exchange-image-amd64-9567408` 已下载验证：压缩包解压后 `gift-exchange-image-amd64.tar.gz` 与 `SHA256SUMS.txt` 的 SHA-256 一致；镜像层无 `app/config/app.json`，`gift-exchange:latest` 可由此 tar 载入。GHCR 标签 `latest` 与 `sha-9567408` 已公开可查/可拉取（`ghcr.io/grasste/christmas`）。
- **外部 MySQL 已实际连通并建表**：`192.168.31.65:3306`（MySQL **9.7.0**）；用 root 创建 `gift_exchange` 库和专用账号 `gift_exchange@%`（`GRANT ALL ON gift_exchange.*`，密码为强随机值），应用配置中不保存 root 凭据；启用 TLS（自签证书，`sslRejectUnauthorized=false`）连接。已建 **8 张表**：`users`、`shipping_profiles`、`sessions`、`exchange_state`、`assignments`、`audit_logs`、`schema_migrations`、**`shipments`**；`001_init.sql`、`002_admin_credential_binding.sql`、`003_shipment_tracking.sql` 均已应用。已在独立测试库 `gift_exchange_test` 上跑通全套 17 项接口测试（随后已删除测试库）。
- **运行中的应用已切换至该外部 MySQL**：`http://localhost:8080/api/health` 返回数据库 up；首页倒计时/公开配置正常；管理员 `admin` 登录成功；`tracking.provider=kuaidi100_public`；仅监听 `127.0.0.1:8080`。`scripts\local-start.cmd` 已在本机无 Docker 环境验证可连接外部 MySQL 并启动；迁移 003 已应用到 `gift_exchange`。
- **数据库已清空为未使用状态**（按用户要求执行）：外部 `gift_exchange` 库已重建并由应用重新迁移；清理完成时 `users=0`、`sessions=0`、`shipping_profiles=0`、`assignments=0`、`shipments=0`，`audit_logs` 仅保留系统写入的 `initial_deadline`；`phase=open`、`eligibleCount=0`、`registrationOpen=true`，初始截止时间按当前 `config/app.json` 的 `initialDeadlineAt` 写入（之后管理员在后台修改截止时间会正常追加 `deadline_updated` 审计记录）；管理员仍为 `admin` / `Admin#2026!`（配置未改）。所有旧账号（含此前测试账号）、配对、快递单号、会话与旧日志已清除，需重新登录。
- 管理后台已新增醒目的实时“服务器时间”（活动时区日期 + 时分秒，每秒更新）。用 Playwright 实际登录验证：显示 `2026年12月21日 18:20:48` → 2 秒后变为 `18:20:50`，`datetime` 属性与服务器 UTC 一致；1440 与 390 宽度无横向溢出、无 console error。截图：[admin-server-time.png](docs/screenshots/admin-server-time.png)。
- 当前 `config/app.json` 中的 `database` 已指向 `192.168.31.65:3306` / `gift_exchange`，Docker 部署会直接使用它（应用容器需能访问该局域网地址）。

## 已知边界

- 不设邮箱/手机号验证，没有找回密码或修改昵称/密码页面；请妥善保管登录凭据。
- 物流进度：每位送礼人只维护一条当前运单（快递公司 + 单号），不支持一单多包裹或拆单；修改单号会替换旧单号。未提供“已寄出/已收到”手动确认，也不做短信/推送通知；收礼人页面通过轮询自动获取新单号与进度（已开奖阶段约 12 秒一次），并可点“刷新物流”。默认 `kuaidi100_public` 是免 key 的公共 Web 查询接口，可能限流、延迟或对未揽收/无效单号返回“查无结果”；正式使用建议切换 `tracking.provider="kuaidi100"` 配置官方实时查询 API（`customer`/`key`）。部分快递（如顺丰）官方查询可能需要收件手机号后四位，本功能未采集该字段，必要时请到快递官网用单号查询。
- 不支持对**当前轮**重新洗牌或修改已开奖结果；管理员可用「重新开始倒计时」清除上一轮配对与快递单号并开启新一轮（保留账号、收件信息与旧日志，见上文），或重建外部数据库做完全清空。已清除的上一轮结果不可恢复。
- 「重新开始倒计时」会保留已填写的收件信息并让原有参与者继续有资格；若希望所有人重新填写收件信息或清空账号，请使用重建数据库的完全清空方式。
- 不足 3 位合格参与者时不开奖，需管理员延长截止时间。
- 管理员账号/密码、MySQL 凭据与加密密钥都在配置文件中；未做多管理员、角色权限或密钥管理服务（KMS）。
- `database.ssl` / `sslRejectUnauthorized` 支持 TLS 开关与证书校验开关；当前外部 MySQL 使用自签证书，因此关闭了证书校验（流量仍加密）。暂不提供自定义 CA 文件配置；有受信任证书时应把 `sslRejectUnauthorized` 设为 `true`。
- 当前构建机器没有 Docker 引擎，未在本机直接运行 `docker build` / `docker compose up`；已用干净目录等价构建与生产依赖运行时验证，并用 YAML/Compose 配置检查。详见交付说明。
