# 交换礼物 · API 契约

本文档是前后端共同的接口契约。所有接口返回 JSON（`204` 除外），字符编码为 UTF-8。

## 通用约定

- 时间：所有时间戳均为 UTC ISO 8601 字符串（如 `2026-12-25T12:00:00.000Z`）；所有业务时间判断以服务端/数据库时间为准，客户端需用 `serverTime` 校准倒计时。
- 时区：用于展示和后台录入的 IANA 时区由 `GET /api/public/config` 的 `timezone` 给出，默认 `Asia/Shanghai`。
- 认证：用户与管理员使用**两个独立的 HttpOnly Cookie**（`gift_user_session`、`gift_admin_session`）。浏览器自动携带；前端不要尝试读取或保存令牌。
- CSRF：所有 `POST / PUT / PATCH / DELETE` 请求必须带请求头 `X-Requested-With: gift-exchange`。前端 `api` 工具统一添加。缺少该请求头返回 `403 CSRF_REJECTED`。
- 所有 `/api` 响应带 `Cache-Control: no-store`。
- 错误响应统一结构：

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "请检查填写内容。",
    "fields": { "nickname": "昵称需为 2–20 个字符" },
    "details": {}
  }
}
```

`fields` 与 `details` 为可选字段。前端展示 `message`；若有 `fields`，映射到对应输入框下方。

- `401`：未登录或登录失效；`403`：缺少 CSRF 头；`409`：业务冲突；`429`：请求过于频繁；`500`：服务器内部错误。
- 全站普通用户仅能看到自己的收件信息（截止前）与开奖后自己的唯一送礼对象。API 永不返回其他普通用户的收件信息或完整参与者名单。

## 枚举与业务阶段

```ts
type ExchangeStatus = 'collecting' | 'completed';
type ExchangePhase = 'waiting' | 'open' | 'pending_draw' | 'blocked' | 'drawn';
```

`phase` 为服务端推导值：

| phase | 条件 | 含义 |
| --- | --- | --- |
| `waiting` | collecting 且未设置截止时间 | 等待管理员公布截止时间 |
| `open` | collecting 且 `now < deadlineAt` | 收件信息征集中 |
| `pending_draw` | collecting 且已到截止时间，且达到最低人数 | 已到点，自动开奖即将完成（客户端应短轮询） |
| `blocked` | collecting 且已到截止时间，但合格人数不足 3 | 无法完成“不送自己、不互送”的完全洗牌；等待管理员延长截止时间 |
| `drawn` | completed | 本轮已开奖，结果锁定（管理员可「重新开始倒计时」开启新一轮） |

`minParticipants = 3`。合格参与者 = 已注册且已保存完整收件信息的普通用户。

### 截止与开奖规则

- 截止时间到达后立即锁定收件信息，迟到提交会被拒绝。
- 到达截止时间且合格人数 ≥ 3 时，服务端在约 1 秒内**自动洗牌**；服务重启后也会补做。
- 洗牌是均匀随机的合法排列：每位合格者恰好送出 1 份、收到 1 份；**不送自己、不互送（不存在 A→B 且 B→A）**。因此最低需要 3 人。
- 合格人数不足 3 时不会产生任何结果，管理员可将截止时间改到未来以重新开放收集。
- 开奖后当前轮次结果锁定，截止时间与收件信息不可再修改；新用户注册关闭，已有用户仍可登录。管理员可用 `POST /api/admin/countdown/restart` **重新开始倒计时**开启新一轮：清除上一轮配对结果、快递单号与开奖时间，保留账号、登录状态与已填写的收件信息，重新开放注册并开始新的倒计时；旧操作日志保留。该操作不可恢复上一轮结果。

## 公共接口

### `GET /api/health`

`200`：`{ "status": "ok", "database": "up", "timestamp": "..." }`；数据库不可用时 `503`。

### `GET /api/public/config`

无需登录。

```json
{
  "serverTime": "2026-12-21T09:30:00.000Z",
  "timezone": "Asia/Shanghai",
  "minParticipants": 3,
  "exchange": {
    "status": "collecting",
    "phase": "open",
    "deadlineAt": "2026-12-25T12:00:00.000Z",
    "drawnAt": null,
    "eligibleCount": 5,
    "registrationOpen": true
  }
}
```

`eligibleCount` 是已填写收件信息的合格人数；`registrationOpen` 在 `status === 'collecting'` 时为 `true`。

## 用户认证

### `GET /api/auth/session`

无需登录，用于页面启动时判断会话。

```json
{ "user": { "nickname": "小满" }, "admin": { "username": "admin" } }
```

未登录对应字段为 `null`。用户与管理员会话互不影响。

### `POST /api/auth/register`

请求：`{ "nickname": "小满", "password": "至少8位密码" }`

- 昵称：去首尾空白、合并连续空格；2–20 个字符；允许 Unicode 字母/数字、汉字、空格及 `_ - · .`；经 NFKC + 小写归一后唯一；不能与管理员用户名或保留名相同。
- 密码：8–72 个字符，**不裁剪空白**。
- 仅 `collecting` 阶段允许注册；开奖后返回 `409 REGISTRATION_CLOSED`。
- 成功后自动登录并设置用户 Cookie。`201`：`{ "user": { "nickname": "小满" } }`。
- 错误：`400 VALIDATION_ERROR`（`fields` 可含 `nickname`、`password`）；`409 NICKNAME_TAKEN`；`409 REGISTRATION_CLOSED`；`429 RATE_LIMITED`。

### `POST /api/auth/login`

请求：`{ "nickname": "小满", "password": "..." }`。

- `200`：`{ "user": { "nickname": "小满" } }`，设置用户 Cookie。
- 失败统一 `401 INVALID_CREDENTIALS`，`message: "昵称或密码不正确。"`。
- `400 VALIDATION_ERROR`（空值）；`429 RATE_LIMITED`。

### `POST /api/auth/logout`

`204`，无响应体。删除当前用户会话并清除用户 Cookie；幂等（未登录也返回 204）。

## 普通用户接口（需用户会话）

以下接口未登录时返回 `401 UNAUTHENTICATED`。

### `GET /api/me`

```json
{
  "serverTime": "2026-12-21T09:30:00.000Z",
  "timezone": "Asia/Shanghai",
  "minParticipants": 3,
  "user": { "nickname": "小满" },
  "exchange": {
    "status": "collecting",
    "phase": "open",
    "deadlineAt": "2026-12-25T12:00:00.000Z",
    "drawnAt": null,
    "eligibleCount": 5,
    "registrationOpen": true
  },
  "shipping": {
    "recipientName": "林小满",
    "recipientPhone": "13800138000",
    "shippingAddress": "上海市徐汇区……",
    "updatedAt": "2026-12-21T09:29:00.000Z"
  },
  "participation": {
    "hasShippingInfo": true,
    "includedInDraw": true,
    "shippingUpdatedAt": "2026-12-21T09:29:00.000Z"
  },
  "assignment": null,
  "tracking": {
    "outgoing": null,
    "incoming": null
  }
}
```

字段说明：

- `shipping`：仅在 `status === 'collecting'` 时可能非空，表示**当前用户自己**填写的收件信息；`status === 'completed'` 后恒为 `null`。
- `participation.hasShippingInfo`：当前是否有收件信息；开奖后若在抽签名单中仍为 `true`。
- `participation.includedInDraw`：开奖前等于 `hasShippingInfo`；开奖后表示是否真正进入本轮洗牌（即有 `assignment`）。
- `assignment`：仅当 `status === 'completed'` 且当前用户是合格参与者时非空，且**只包含其唯一送礼对象**：

```json
{
  "recipientNickname": "阿澈",
  "recipientName": "林澈",
  "recipientPhone": "13900139000",
  "shippingAddress": "北京市朝阳区……",
  "drawnAt": "2026-12-25T12:00:01.000Z"
}
```

- `tracking.outgoing`：当前用户作为送礼人提交的快递单号及物流进度；开奖前/未提交时为 `null`。
- `tracking.incoming`：当前用户即将收到的礼物的快递单号及物流进度（由送礼人提交）；未提交时为 `null`。**不包含送礼人昵称、用户 id 或任何可识别身份字段**；管理员概览接口也不返回快递单号。
- 开奖后未参与抽签的用户：`shipping: null`、`assignment: null`、`tracking: { outgoing: null, incoming: null }`、`participation.hasShippingInfo: false`、`participation.includedInDraw: false`。  
开奖前未填写信息的用户：`shipping: null`、`assignment: null`、`participation.hasShippingInfo: false`。

### `PUT /api/me/shipping`

请求：

```json
{
  "recipientName": "林小满",
  "recipientPhone": "13800138000",
  "shippingAddress": "上海市徐汇区……"
}
```

校验（服务端会先去除首尾空白）：

- `recipientName`：1–40 个字符，不能只有空白；合并连续空格；不能含控制字符。
- `recipientPhone`：允许数字、空格、`+ - ( )`；数字总数 7–15；总长度 7–24；去除首尾空白。
- `shippingAddress`：5–200 个字符；保留换行，合并连续空格；不能含除换行/制表符外的控制字符。

只能在 `collecting` 且未到截止时间时提交：

- 已设置截止时间且 `now >= deadlineAt`：`409 DEADLINE_PASSED`（`message: "截止时间已到，收件信息已锁定。"`）。
- 已开奖：`409 DRAW_COMPLETED`（`message: "本轮已开奖，收件信息已锁定。"`）。
- 校验失败：`400 VALIDATION_ERROR` + `fields`。
- 成功 `200`：

```json
{
  "shipping": {
    "recipientName": "林小满",
    "recipientPhone": "13800138000",
    "shippingAddress": "上海市徐汇区……",
    "updatedAt": "2026-12-21T09:29:00.000Z"
  },
  "participation": {
    "hasShippingInfo": true,
    "includedInDraw": true,
    "shippingUpdatedAt": "2026-12-21T09:29:00.000Z"
  },
  "serverTime": "2026-12-21T09:29:00.000Z"
}
```

首次保存与截止前更新均使用此接口（upsert）。

### 快递单号与物流进度对象

`tracking.outgoing` 与 `tracking.incoming` 使用同一结构（`incoming` 不泄露送礼人身份）：

```json
{
  "carrierCode": "shunfeng",
  "carrierName": "顺丰速运",
  "trackingNumber": "SF1234567890",
  "submittedAt": "2026-12-21T10:32:00.000Z",
  "updatedAt": "2026-12-21T10:32:00.000Z",
  "progress": {
    "available": true,
    "stateCode": "3",
    "stateLabel": "已签收",
    "description": "快件已签收，签收人：本人",
    "events": [
      { "time": "2026-12-21 15:20:00", "context": "快件已签收，签收人：本人", "location": "上海市浦东新区" },
      { "time": "2026-12-21 09:05:00", "context": "快件正在派送中，请保持电话畅通", "location": "上海市浦东新区" }
    ],
    "syncedAt": "2026-12-21T10:33:02.000Z",
    "source": "kuaidi100_public",
    "message": null
  }
}
```

- `events` 统一按时间**从新到旧**排序（最多 60 条）；只保留快递公司事件的时间、描述、地点，不返回原始接口的其它字段（如发件人/收件人信息）。
- `progress.available`：是否已有可展示的物流状态或轨迹。
- `progress.stateLabel`：中文状态，如“运输中 / 已揽收 / 派送中 / 已签收 / 暂无物流信息 / 物流进度暂不可用 / 尚未查询”。
- `progress.message`：查询失败、未配置查询或暂无结果时的说明（不阻断单号保存与展示）；有缓存轨迹时仍会返回已有事件。
- `progress.source`：`kuaidi100_public`（快递100 公共查询）、`kuaidi100`（快递100 官方实时查询）或 `null`。
- 查询 API 失败/超时不会导致提交或刷新接口 5xx；单号始终保存，失败原因写入 `progress.message`。
- `progress.syncedAt` 为最近一次向物流 API 发起查询（或尝试）的时间；服务端按 `tracking.refreshCooldownSeconds` 对同一运单做冷却，避免频繁请求外部接口。

允许的 `carrierCode`：`shunfeng`（顺丰速运）、`zhongtong`（中通快递）、`yuantong`（圆通速递）、`shentong`（申通快递）、`yunda`（韵达快递）、`jd`（京东物流）、`ems`（EMS）、`youzhengguonei`（邮政快递包裹）、`jtexpress`（极兔速递）、`debangwuliu`（德邦快递）、`other`（其他 / 不确定；只保存与展示单号，不自动查询）。

### `PUT /api/me/tracking`

开奖后，由送礼人为自己的送礼对象提交/更新快递单号：

```json
{ "carrierCode": "shunfeng", "trackingNumber": "SF 1234 5678 90" }
```

- 单号会去除所有空白并转大写；校验为 6–40 位字母、数字或连字符；`carrierCode` 必须在上述列表中。失败返回 `400 VALIDATION_ERROR`，`fields` 可含 `carrierCode`、`trackingNumber`。
- 仅 `status === 'completed'` 时允许：开奖前返回 `409 NOT_DRAWN`（`message: "开奖后才能填写快递单号。"`）；无本轮送礼对象的用户返回 `403 NOT_ELIGIBLE`。
- 每个送礼人只有一条当前运单（按 `giver_user_id` upsert）；重复提交相同单号不会重置进度；修改快递公司或单号会清除旧进度并立即重新查询一次。
- 保存后服务端会尝试查询一次物流进度（受超时与冷却限制）；即使查询失败，`200` 仍返回保存后的单号及 `progress.message`。
- 成功 `200`：`{ "tracking": { "outgoing": TrackingInfo, "incoming": TrackingInfo | null }, "serverTime": "..." }`（结构见上）。
- 收礼人通过自己的 `GET /api/me` 的 `tracking.incoming` 获取同一单号与进度；除该收礼人与送礼人本人外，其他用户和后台概览接口都看不到该单号。

### `POST /api/me/tracking/refresh`

刷新当前用户相关的物流进度：会分别同步 `outgoing`（当前用户寄出的礼物）与 `incoming`（当前用户将收到的礼物）对应的运单，随后返回与 `PUT /api/me/tracking` 相同的 `{ tracking, serverTime }` 结构。

- 请求体可为空；需要登录与 CSRF 请求头。
- 对每个运单遵循服务端冷却时间（`tracking.refreshCooldownSeconds`，默认 20 秒）；冷却内不会重复请求外部 API，直接返回当前缓存视图。页面在进度过期时也会自动调用此接口。
- 没有任何运单时返回 `{ "tracking": { "outgoing": null, "incoming": null }, "serverTime": "..." }`，不报错。

## 管理员认证

### `POST /api/admin/auth/login`

请求：`{ "username": "...", "password": "..." }`；与配置文件 `config/app.json` 中的 `admin` 字段比对。`username` 去首尾空白，密码不处理。

管理员会话绑定当前配置凭据的哈希标签：修改 `admin.username` 或 `admin.password` 并重启后，旧管理员会话立即失效。

- `200`：`{ "admin": { "username": "..." } }`，设置管理员 Cookie。
- `401 INVALID_CREDENTIALS`：`message: "管理员账号或密码不正确。"`。
- `429 RATE_LIMITED`。

### `POST /api/admin/auth/logout`

`204`，删除管理员会话并清除管理员 Cookie。

## 管理员接口（需管理员会话）

未登录或管理员用户名已变更时返回 `401 ADMIN_UNAUTHENTICATED`。管理员接口**不返回**任何收件人的姓名、电话、地址明文或密文。

### `GET /api/admin/overview`

```json
{
  "serverTime": "2026-12-21T09:30:00.000Z",
  "timezone": "Asia/Shanghai",
  "minParticipants": 3,
  "admin": { "username": "admin" },
  "exchange": {
    "status": "collecting",
    "phase": "open",
    "deadlineAt": "2026-12-25T12:00:00.000Z",
    "drawnAt": null,
    "eligibleCount": 5,
    "registrationOpen": true,
    "registeredCount": 7,
    "incompleteCount": 2,
    "assignmentCount": 0
  },
  "participants": [
    {
      "nickname": "小满",
      "registeredAt": "2026-12-21T09:10:00.000Z",
      "hasShippingInfo": true,
      "shippingUpdatedAt": "2026-12-21T09:29:00.000Z",
      "includedInDraw": false
    }
  ],
  "assignments": null,
  "auditLogs": [
    {
      "id": 3,
      "actor": "admin",
      "action": "deadline_updated",
      "summary": "将截止时间设为 2026-12-25 20:00（Asia/Shanghai）",
      "createdAt": "2026-12-21T09:20:00.000Z"
    }
  ]
}
```

- `participants` 按注册时间升序，仅含昵称、时间与填写状态。
- `assignments`：开奖前为 `null`；开奖后为数组，按送出者注册先后排序：
  `[{ "giverNickname": "小满", "recipientNickname": "阿澈", "assignedAt": "..." }]`。
- `auditLogs`：最近 20 条，按时间倒序。
- 开奖后 `eligibleCount === assignmentCount`，`includedInDraw` 对进入抽签者为 `true`。
- `incompleteCount = registeredCount - eligibleCount`。

### `PUT /api/admin/deadline`

请求：`{ "deadlineAt": "2026-12-25T12:00:00.000Z" }`（必须是带时区的 ISO 时间，前端按活动时区换算为 UTC）。

- 只能在 `collecting` 阶段设置；已开奖返回 `409 DRAW_COMPLETED`。
- 新截止时间必须晚于服务端当前时间（至少 1 秒）；否则 `400 INVALID_DEADLINE`（`message: "截止时间必须晚于当前时间。"`）。
- 允许把已被推迟/人数不足的截止时间改到未来；成功后重新回到 `open`。
- 成功 `200`：返回与 `GET /api/admin/overview` 相同结构的完整对象。
- 写入一条审计日志 `deadline_updated`。

### `POST /api/admin/countdown/restart`

「重新开始倒计时」：开始新一轮并重置倒计时。**可在任意阶段调用，包括已开奖之后**（已开奖后也是再次测试 / 开启新一轮的入口）。

请求：`{ "durationMinutes": 30 }`

- `durationMinutes`：必填，1–10080 的整数分钟；否则 `400 VALIDATION_ERROR`，带 `fields.durationMinutes`。
- 成功 `200`：返回与 `GET /api/admin/overview` 相同结构的完整对象，此时 `exchange.status: "collecting"`、`phase: "open"`、`drawnAt: null`、`assignments: null`，`deadlineAt` 约等于服务端当前时间 + `durationMinutes`。
- 清除：当前轮次的 `assignments`（配对结果）、`shipments`（快递单号与物流快照）、`exchange_state.drawn_at`，并解除已开奖锁定。
- 保留：所有 `users`、`sessions`（用户和管理员仍保持登录）、`shipping_profiles`（已填写的收件信息仍有效，参与者可在新截止前修改）、旧 `audit_logs`。
- 成功后 `registrationOpen` 重新为 `true`、`eligibleCount` 等于仍保留收件信息的参与人数；到新截止时间后会重新自动开奖（不足 3 人则进入 `blocked`）。
- 写入一条审计日志 `countdown_restarted`（actor 为当前管理员用户名），不删除旧日志。
- 清除的配对结果和快递单号无法恢复；页面会先显示确认区，要求管理员二次确认。

### `POST /api/admin/draw`

请求体为空。用于到点后手动补触发；正常情况下调度器已自动完成。服务端在事务与行锁中再次校验并开奖。

- `200`：返回与 `GET /api/admin/overview` 相同结构的完整对象（`status: "completed"`）。
- `409 ALREADY_DRAWN`：`message: "本轮已经完成开奖。"`。
- `409 NO_DEADLINE`：`message: "请先设置截止时间。"`。
- `409 DEADLINE_NOT_REACHED`：`message: "截止时间尚未到达，暂时不能开奖。"`。
- `409 INSUFFICIENT_PARTICIPANTS`：`message: "至少需要 3 位已填写收件信息的参与者，才能完成不送自己、不互送的完全洗牌。"`，并带 `details: { eligibleCount, minParticipants: 3 }`。
- 写入审计日志 `draw_completed`；自动开奖的 `actor` 为 `system`，手动触发为当前管理员用户名。

## 前端页面与可测试性约定

路由：

| 路径 | 页面 |
| --- | --- |
| `/` | 品牌首页 + 用户登录/注册；若已有用户会话则跳转 `/app` |
| `/app` | 普通用户控制台；无用户会话时跳转 `/` |
| `/admin/login` | 管理员登录；已有管理员会话时跳转 `/admin` |
| `/admin` | 管理后台；无管理员会话时跳转 `/admin/login` |
| 其他 | 品牌化 404 页面 |

前端在 HTML 中提供以下稳定的 `data-testid`（不改变可见文案和语义）：

- 公共：`countdown`、`countdown-days`、`countdown-hours`、`countdown-minutes`、`countdown-seconds`、`toast`。
- 首页：`landing-page`、`tab-login`、`tab-register`、`login-form`、`login-nickname`、`login-password`、`login-submit`、`login-error`、`register-form`、`register-nickname`、`register-password`、`register-confirm-password`、`register-submit`、`register-error`、`admin-entry-link`。
- 用户控制台：`user-dashboard`、`user-greeting`、`user-logout`、`deadline-label`、`phase-label`、`shipping-form`、`shipping-save`、`shipping-saved`、`shipping-error`、`shipping-readonly-note`、`blocked-notice`、`pending-draw`、`waiting-notice`、`not-in-draw`、`assignment-card`、`recipient-nickname`、`recipient-name`、`recipient-phone`、`recipient-address`、`copy-address`。
- 物流追踪（开奖后）：`outgoing-tracking`、`tracking-saved`、`tracking-form`、`tracking-carrier`、`tracking-number`、`tracking-submit`、`tracking-error`、`outgoing-tracking-carrier`、`outgoing-tracking-number`、`copy-outgoing-tracking`、`outgoing-tracking-progress`、`outgoing-tracking-status`、`outgoing-tracking-events`、`outgoing-tracking-message`、`outgoing-tracking-refresh`；`incoming-tracking`、`incoming-tracking-empty`、`incoming-tracking-carrier`、`incoming-tracking-number`、`copy-incoming-tracking`、`incoming-tracking-progress`、`incoming-tracking-status`、`incoming-tracking-events`、`incoming-tracking-message`、`incoming-tracking-refresh`。
- 管理员登录：`admin-login-page`、`admin-username`、`admin-password`、`admin-login-submit`、`admin-login-error`、`admin-back-link`。
- 管理后台：`admin-dashboard`、`admin-logout`、`admin-server-time`、`admin-deadline-form`、`admin-deadline-input`、`admin-deadline-submit`、`admin-deadline-error`、`admin-deadline-label`、`admin-draw-button`、`admin-draw-error`、`admin-stat-registered`、`admin-stat-eligible`、`admin-stat-incomplete`、`admin-stat-phase`、`admin-participants`、`admin-assignments`、`admin-audit-log`、`admin-restart-panel`、`admin-restart-duration`、`admin-restart-button`、`admin-restart-confirm`、`admin-restart-cancel`、`admin-restart-error`、`admin-restart-success`。

输入框必须使用正确的 `<label for>`（可见标签：`昵称`、`密码`、`确认密码`、`收件人姓名`、`收件手机号`、`收件地址`、`快递公司`、`快递单号`、`管理员用户名`、`管理员密码`），并保留 `name` 属性（`nickname`、`password`、`confirmPassword`、`recipientName`、`recipientPhone`、`shippingAddress`、`carrierCode`、`trackingNumber`、`username`）。错误使用 `role="alert"`，成功提示使用 `role="status"`。
