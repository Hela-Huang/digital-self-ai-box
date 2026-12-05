# AI-Box V1.0 Spec

## Why

AI-Box 需要一套可运行的 V1.0，覆盖《PRD》《前后端开发说明书》《算法接口需求说明书》定义的全部功能：邀请码注册 → 培养 AI 分身 → 他人提问 → AI 生成回答 → 箱主审核 → 公开发布 → 运营管理。算法团队接口尚未就绪，因此系统必须在不依赖真实算法服务的前提下跑通业务，并把算法调用收敛到一个可替换的适配层。

## 一、架构总览

### 1.1 分层结构

```
浏览器
  │
  ▼
web（React SPA，静态产物）
  │  /api/*  （同源反代，开发期由 Vite 代理）
  ▼
server（Fastify，Node.js）
  ├── routes/      HTTP 接入层：参数校验（Zod）、限流、鉴权、响应封装
  ├── services/    业务层：账号、分身会话、提问箱、审核、公开主页、运营
  ├── ai/          算法适配层：AiProvider 接口 + MockProvider + HttpProvider
  ├── jobs/        进程内异步任务队列（A4 回答生成、失败重试、启动恢复）
  ├── db/          Drizzle schema、迁移、连接（SQLite WAL）
  └── lib/         密码哈希、Token、错误码、request_id、日志
  │
  ▼
SQLite 单文件数据库（容器内挂载卷持久化）
  │
  ▼
算法服务（当前为 MockProvider，可切换为 HTTP 真实服务）
```

### 1.2 请求链路

```
用户操作 → web → server/routes（鉴权 + 校验 + 限流）
        → services（业务规则 + 事务）
        → db（落库）
        → ai/AiProvider（需要生成时）
        → db（保存生成结果）
        → 统一响应 / SSE 事件流 → web
```

前端不直接调用算法服务，所有算法请求由后端代理。

### 1.3 关键边界

| 边界        | 约定                                                    |
| --------- | ----------------------------------------------------- |
| 前端 ↔ 后端   | 仅 `/api/*`，JSON；聊天使用 SSE；错误结构统一                       |
| 后端 ↔ 算法   | 仅 `AiProvider` 接口；业务代码禁止直连算法服务                        |
| 后端 ↔ 数据库  | 仅 `services` 访问 `db`，`routes` 不写 SQL                  |
| 公开 ↔ 私有   | 公开接口只读已发布内容，与私有接口物理分路由前缀（`/api/public/*` 与其余）         |
| 用户端 ↔ 运营端 | 同一后端、同一用户表，以 `role` 区分；管理接口统一 `/api/admin/*` 且强制管理员校验 |

## 二、技术选型

版本策略：全部依赖在安装时取最新稳定版，不锁死旧版本；主版本以以下基线为准，安装时若已有更新主版本则在任务中记录并评估。

| 层次      | 选型                                                              | 选择理由                                  | 备选与取舍                                          |
| ------- | --------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------- |
| 语言      | TypeScript（前后端统一）                                               | 契约类型可共享，减少前后端字段漂移                     | 纯 JS 缺少类型约束                                    |
| 前端框架    | React 19 + Vite 7                                               | 生态成熟、构建快、dev 代理简单                     | Next.js：SSR 对本项目无必要，且与「后端统一代理算法」分层冲突           |
| 前端路由    | React Router v7                                                 | 嵌套路由与守卫简单                             | TanStack Router：类型更强但学习成本高                     |
| 前端数据层   | TanStack Query v5                                               | 缓存、轮询、失效刷新开箱即用（未读提示、生成状态轮询）           | 手写 fetch：重复造轮子                                 |
| 样式      | Tailwind CSS v4（`@tailwindcss/vite`）                            | 令牌化设计系统，无运行时开销                        | CSS Modules：令牌管理分散                             |
| 后端框架    | Fastify 5                                                       | 性能与插件生态（cookie、rate-limit、cors）成熟，类型好 | Express 5：中间件生态更老；Hono：更轻但插件生态弱于 Fastify       |
| 参数校验    | Zod 4                                                           | 与 Drizzle、类型推导联动，前后端可复用规则             | Joi/Ajv：类型推导弱                                  |
| 数据库     | SQLite（better-sqlite3，WAL 模式）                                   | 零运维、单文件、事务强；MVP/内测规模足够                | PostgreSQL：并发与备份更强，但需外部服务；代码层用 Drizzle 抽象，后续可迁 |
| ORM 与迁移 | Drizzle ORM + drizzle-kit                                       | SQL 优先、类型安全、迁移脚本可控、无二进制引擎             | Prisma：引擎体积大、SQLite 迁移体验一般                     |
| 认证      | `node:crypto` scrypt 哈希 + HMAC-SHA256 签名 Token（httpOnly Cookie） | 零第三方鉴权依赖，够用且可控                        | 第三方 OAuth：V1 无需求                               |
| 算法对接    | 自定义 `AiProvider` + Mock/Http 双实现                                | 算法未就绪也能跑通；切换真实服务不改业务                  | 直连：无法并行开发                                      |
| 流式输出    | SSE（`text/event-stream`）                                        | 浏览器原生支持、单向推送足够、与 HTTP 同端口             | WebSocket：双向能力用不上，运维更复杂                        |
| 异步任务    | 进程内队列 + 数据库状态机                                                  | 无需 Redis；状态落库可恢复、可重试                  | BullMQ+Redis：V1 过重                             |
| 限流      | `@fastify/rate-limit`                                           | 按路由配置，登录/注册/提问独立阈值                    | 自研：易漏                                          |
| 日志      | pino（Fastify 内置）+ `request_id`                                  | 结构化日志便于排障                             | console：无结构                                    |
| 测试      | Vitest + Fastify `inject`                                       | 无需起端口即可测接口与状态机                        | Jest：配置更重                                      |
| 部署      | Docker 多阶段构建 + docker compose + nginx 静态托管                      | 环境一致、一键启动、SQLite 卷持久化                 | 裸机 Node + PM2：依赖宿主机环境                          |

### 2.1 环境前置条件（必须先满足）

1. Node.js 与 npm 必须在 shell 的 PATH 中可用（首次探测到 v26.13.1，后续探测不到，需确认安装位置）。
2. Docker Desktop / Docker Engine 必须安装，否则容器构建与启动无法验证。
3. 若 `better-sqlite3` 在当前 Node 版本无可用预编译产物，改用 Node 内置 `node:sqlite`，由 `server/src/db` 内薄适配层屏蔽差异（同一套 schema 与查询）。
4. 算法服务地址与鉴权方式（后续联调时提供，不阻塞开发）。

## 三、目录结构

```
.
├── package.json              # npm workspaces + 统一脚本
├── docker-compose.yml
├── .env.example
├── server/
│   ├── Dockerfile
│   ├── drizzle.config.ts
│   └── src/
│       ├── index.ts          # 启动入口（迁移 → 任务恢复 → 监听）
│       ├── app.ts            # Fastify 实例装配（测试可复用）
│       ├── config.ts         # 环境变量解析（Zod）
│       ├── db/               # schema.ts / client.ts / migrate.ts / seed
│       ├── lib/              # password.ts / token.ts / errors.ts / ids.ts / logger.ts
│       ├── ai/               # provider.ts(接口) / mock.ts / http.ts / types.ts
│       ├── jobs/             # queue.ts / generate-answer.ts / recover.ts
│       ├── routes/           # auth / users / persona / questions / answers / public / admin / health
│       └── services/          # auth / persona / question / answer / public / admin
└── web/
    ├── Dockerfile
    ├── nginx.conf
    └── src/
        ├── main.tsx / router.tsx / providers.tsx
        ├── api/              # client.ts / 各类请求封装 / SSE 读取
        ├── design/           # tokens.css / 基础组件
        ├── features/         # auth / persona / inbox / public / admin
        └── components/
```

## 四、数据模型

| 表                 | 关键字段                                                                                                                 | 说明                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| users             | id、username（唯一，公开 slug）、password\_hash、nickname、avatar、bio、role（user/admin）、status、created\_at                       | 公开主页标识使用 username，不用自增 ID                                                |
| invitation\_codes | id、code\_hash、status（available/used/disabled）、expires\_at、used\_by、used\_at、created\_by、created\_at                  | 不存明文                                                                     |
| personas          | id、owner\_user\_id（唯一）、status、created\_at                                                                            | 注册时创建                                                                    |
| conversations     | id、owner\_user\_id、title、created\_at、updated\_at                                                                     | 归属用户                                                                     |
| messages          | id、conversation\_id、sender\_type（user/assistant）、content、scene、status、reply\_to\_message\_id、request\_id、created\_at | 纠正/重新生成通过 `reply_to_message_id` 关联原消息，不覆盖原消息                             |
| questions         | id、owner\_user\_id、asker\_user\_id、content、is\_anonymous、status、idempotency\_key、created\_at、updated\_at             | 状态：pending/generating/awaiting\_review/published/rejected/failed/deleted |
| answers           | id、question\_id（唯一）、owner\_user\_id、ai\_content、final\_content、status、published\_at、created\_at、updated\_at          | 状态：generating/awaiting\_review/published/rejected/deleted；AI 原文与发布版本分离   |
| operation\_logs   | id、operator\_id、action、target\_type、target\_id、detail、created\_at                                                    | 管理员操作与关键业务操作留痕                                                           |
| request\_dedup    | request\_id（唯一）、scene、response\_snapshot、created\_at                                                                 | 算法请求去重与重试                                                                |

索引与约束：username 唯一、questions(owner\_user\_id, status)、answers(question\_id) 唯一、messages(conversation\_id, created\_at)、questions(idempotency\_key) 唯一、SQLite 开启外键与 WAL。

## 五、接口契约概览

统一响应：`{ data }` 或 `{ error: { code, message, request_id } }`；所有请求带 `X-Request-Id`（缺省由服务端生成）。

| 分组   | 接口                                                                                                                                                                                                                                                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 健康检查 | `GET /api/health`（含数据库连通性）                                                                                                                                                                                                                                                                    |
| 账号   | `POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/users/me`、`PATCH /api/users/me`                                                                                                                                                                            |
| 分身会话 | `POST /api/persona/sessions`、`GET /api/persona/sessions`、`GET /api/persona/sessions/:id/messages`                                                                                                                                                                                             |
| 分身对话 | `POST /api/persona/chat`（SSE 流式）、`POST /api/persona/chat/sync`（非流式回退）、`POST /api/persona/correction`（SSE）、`POST /api/persona/messages/:id/regenerate`、`POST /api/persona/guide`（A5）                                                                                                           |
| 公开   | `GET /api/public/users/:username`、`GET /api/public/users/:username/answers`                                                                                                                                                                                                                   |
| 提问箱  | `POST /api/questions`（需登录、幂等、限流）、`GET /api/questions/inbox`、`GET /api/questions/:id`、`GET /api/questions/:id/answer`                                                                                                                                                                          |
| 审核   | `POST /api/questions/:id/answer/regenerate`、`POST /api/questions/:id/answer/publish`、`PATCH /api/questions/:id/answer`、`POST /api/questions/:id/answer/reject`                                                                                                                                |
| 运营   | `GET /api/admin/users`、`PATCH /api/admin/users/:id`、`GET /api/admin/questions`、`DELETE /api/admin/questions/:id`、`GET /api/admin/answers`、`DELETE /api/admin/answers/:id`、`GET /api/admin/invitations`、`POST /api/admin/invitations`、`PATCH /api/admin/invitations/:id`、`GET /api/admin/logs` |

### 5.1 SSE 事件格式（聊天）

```
event: meta    data: {"message_id":"msg_x","request_id":"req_x","scene":"persona_chat"}
event: delta   data: {"text":"逐段内容"}
event: done    data: {"message_id":"msg_x","status":"success"}
event: error   data: {"code":"AI_TIMEOUT","message":"...","request_id":"req_x"}
```

约束：用户消息在流开始前落库；流中断或生成失败时，该 AI 消息标记失败并保留已生成片段，前端可重试；`done` 为唯一结束标识。

## 六、关键机制

| 机制   | 设计                                                                                                                         |           |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | :-------- |
| 认证   | scrypt 加盐哈希；Token 含 `sub`、`role`、`exp`，httpOnly + SameSite=Lax Cookie；`requireAuth` / `requireAdmin` 两个钩子                  |           |
| 算法适配 | `AiProvider.generate(request): Promise<AiResponse>` 与 `stream(request, onEvent)`；Mock 支持延迟、超时、失败、空内容注入；\`AI\_PROVIDER=mock | http\` 切换 |
| 异步生成 | 问题创建即入队；执行时先置 `generating`，成功置 `awaiting_review`，失败置 `failed`；进程启动时把 `pending`/`generating` 记录重新入队                         |           |
| 幂等   | 提问提交支持 `Idempotency-Key`；算法请求按 `request_id` 在 `request_dedup` 去重并缓存响应快照                                                    |           |
| 并发安全 | 审核操作使用条件更新（`WHERE status = 'awaiting_review'`），受影响行数为 0 时返回状态冲突                                                            |           |
| 限流   | 登录、注册、提问、纠正/重新生成分别配置阈值                                                                                                     |           |
| 错误码  | `AUTH_*`、`INVITE_*`、`VALIDATION_*`、`AI_*`、`NOT_FOUND`、`FORBIDDEN`、`CONFLICT`、`RATE_LIMITED`、`INTERNAL`                     |           |
| 通知   | 暂不接入邮件/短信；前端轮询收件箱与待审核数量（间隔 15s，页面隐藏时暂停）                                                                                    |           |
| 内容长度 | 提问与消息设置最大长度；上下文超长时由适配层截断，不直接报错                                                                                             |           |

## 七、部署与运维（Docker）

* `server/Dockerfile`：多阶段构建（builder 装依赖并编译，runtime 仅保留产物与必要依赖），非 root 用户运行。
* `web/Dockerfile`：构建静态产物 → `nginx:alpine`，`nginx.conf` 将 `/api` 反代到 server（含 SSE 所需的 `proxy_buffering off`）。
* `docker-compose.yml`：`server` + `web` 两个服务；SQLite 数据目录挂载具名卷；`server` 健康检查依赖 `/api/health`；`web` 依赖 `server` 健康。
* 启动顺序：容器 entrypoint 先执行迁移，再启动服务。
* 配置：全部经环境变量注入（`PORT`、`JWT_SECRET`、`DATABASE_PATH`、`AI_PROVIDER`、`AI_SERVICE_URL`、`AI_SERVICE_TOKEN`、`CORS_ORIGIN`）。
* 备份：`npm run db:backup` 使用 SQLite 在线备份输出到带时间戳文件；日志输出到 stdout 供容器采集。

## 八、分阶段交付与验收门

每个阶段完成后停下，交付可运行结果并附验收方式，你确认后再进入下一阶段。

| 阶段 | 内容                              | 验收方式                                          |
| -- | ------------------------------- | --------------------------------------------- |
| 0  | 工程骨架、数据库 schema 与迁移、健康检查        | `npm run db:migrate` + `GET /api/health` 返回正常 |
| 1  | 账号、邀请码、认证                       | 接口测试 + 浏览器走通注册/登录/登出                          |
| 2  | 算法适配层、分身培养（含 SSE 流式、引导、纠正、重新生成） | 接口测试 + 浏览器对话实测                                |
| 3  | 提问箱、公开主页、提问提交、异步生成              | 接口测试 + 浏览器实测实名/匿名提问与主页                        |
| 4  | 回答审核与发布                         | 接口测试（含并发/越权）+ 浏览器实测三种操作                       |
| 5  | 运营管理后台                          | 接口测试 + 浏览器实测四类管理与操作日志                         |
| 6  | 容器化与端到端验收                       | `docker compose up` 后完整闭环实测（需本机或目标机具备 Docker） |

## What Changes

* 新建 `server/`：Fastify 后端，含数据层、认证、分身会话（含流式）、提问箱、审核发布、公开主页、运营管理、算法适配层、异步任务。
* 新建 `web/`：React 用户端与运营端，含登录注册、培养、审核、公开主页、提问页、管理后台。
* 新建根目录工程文件：workspaces `package.json`、`docker-compose.yml`、`.env.example`。
* 新建容器化配置：`server/Dockerfile`、`web/Dockerfile`、`web/nginx.conf`。

## Impact

* Affected specs: 无（新建项目）
* Affected code: `server/**`、`web/**`、根目录工程与容器配置文件

## ADDED Requirements

### Requirement: 邀请码注册与登录

系统 SHALL 仅允许持有效邀请码的用户注册，注册成功后自动创建 AI 分身记录与提问箱，并支持登录、登出与登录态校验。

#### Scenario: 有效邀请码注册成功

* **WHEN** 用户提交未被使用、未过期、未停用的邀请码及合规账号信息
* **THEN** 系统在单事务内创建用户、标记邀请码已使用、创建分身记录与提问箱，并返回登录态

#### Scenario: 邀请码不可用

* **WHEN** 用户提交已使用、已停用、已过期或不存在的邀请码
* **THEN** 系统拒绝注册并返回明确错误码，不创建任何用户数据

#### Scenario: 账号或密码不合规

* **WHEN** 用户名不满足 3-20 位小写字母/数字/下划线，或密码不满足「至少 8 位且同时含字母与数字」
* **THEN** 系统拒绝注册，前后端校验规则一致并给出字段级提示

#### Scenario: 登录失败与限流

* **WHEN** 账号不存在或密码错误
* **THEN** 系统返回统一凭证错误，不区分账号是否存在；同一来源高频失败时触发限流

### Requirement: AI 分身会话与消息（A1 / A3）

系统 SHALL 为每位用户提供分身培养会话，保存用户与 AI 的全部消息，并在用户发送消息后调用算法服务生成回复。

#### Scenario: 发送消息并获得回复

* **WHEN** 已登录用户在培养界面发送消息
* **THEN** 后端保存用户消息、调用 `AiProvider`、保存 AI 消息并返回，消息按时间顺序可回读

#### Scenario: 生成失败保留用户输入

* **WHEN** 算法服务返回失败或超时
* **THEN** 用户消息仍然保存，AI 消息标记失败，前端允许基于该消息重试

#### Scenario: 会话隔离

* **WHEN** 用户请求会话或消息
* **THEN** 后端仅返回归属于当前登录用户的会话与消息

### Requirement: 流式输出

系统 SHALL 以 SSE 方式流式返回培养界面的 AI 回复，并提供非流式回退接口。

#### Scenario: 增量渲染

* **WHEN** 前端发起流式聊天请求
* **THEN** 后端先返回 `meta` 事件，随后按段返回 `delta` 事件，最后返回唯一的 `done` 结束事件

#### Scenario: 流中断可恢复

* **WHEN** 流中途断开或生成失败
* **THEN** 后端返回 `error` 事件并将该 AI 消息标记失败，已生成片段保留，前端可重试

#### Scenario: 非流式回退

* **WHEN** 客户端不支持 SSE 或主动选择同步接口
* **THEN** `POST /api/persona/chat/sync` 返回完整回答，行为与流式接口一致

### Requirement: AI 主动引导（A5）

系统 SHALL 在用户首次进入培养界面时返回一条 AI 主动引导消息，并支持用户主动请求引导。

#### Scenario: 首次进入自动引导

* **WHEN** 用户进入培养界面且当前会话无任何 AI 消息
* **THEN** 后端调用 A5 场景生成引导内容并作为 AI 消息保存，前端展示该引导

#### Scenario: 用户跳过或直接聊天

* **WHEN** 用户忽略引导直接发送消息
* **THEN** 引导不阻塞聊天，后续按普通会话继续

### Requirement: 用户纠正（A2）

系统 SHALL 允许用户针对某条 AI 消息提交纠正内容，并生成一条新的 AI 消息，不覆盖原消息。

#### Scenario: 纠正生成新回答

* **WHEN** 用户对某条 AI 消息提交纠正内容
* **THEN** 后端校验该消息归属、调用 A2 场景、保存新的 AI 消息并关联原消息，原 AI 消息保持不变

#### Scenario: 纠正他人消息被拒绝

* **WHEN** 用户对不属于自己会话的消息提交纠正
* **THEN** 后端返回无权限错误，不调用算法服务

### Requirement: 重新生成

系统 SHALL 支持对已有 AI 回答重新生成，重新生成结果不得自动替换已发布内容。

#### Scenario: 培养会话内重新生成

* **WHEN** 用户对某条 AI 消息请求重新生成
* **THEN** 系统生成新的 AI 消息并保留历史版本

#### Scenario: 提问箱回答重新生成

* **WHEN** 箱主对待审核回答请求重新生成
* **THEN** 新内容仍进入待审核状态，必须经箱主确认后才可能公开

### Requirement: 算法适配层与统一契约

系统 SHALL 通过单一 `AiProvider` 接口调用算法服务，Mock 实现遵循《算法接口需求说明书》的公共请求/响应字段与异常语义。

#### Scenario: 统一请求与响应

* **WHEN** 任一场景调用算法
* **THEN** 请求包含 `request_id`、`scene`、`owner_user_id` 等公共字段；响应解析 `content`、`message_id`、`status`、`error`

#### Scenario: 场景路由

* **WHEN** 调用方指定 scene
* **THEN** 适配层按 A1/A2/A3/A4/A5 各自输入字段组装请求，A4 请求中 `owner_user_id` 恒为箱主

#### Scenario: 切换真实算法服务

* **WHEN** 配置项 `AI_PROVIDER=http` 且提供算法服务地址
* **THEN** 业务代码无需改动即可改用 HTTP 实现；`AI_PROVIDER=mock` 时使用 Mock

#### Scenario: 异常语义

* **WHEN** 出现输入为空、生成超时、模型异常、生成内容为空、请求重复提交
* **THEN** 适配层返回可区分的错误码，并支持基于 `request_id` 的去重与重试

### Requirement: 提问箱专属链接与公开主页

系统 SHALL 为每位用户生成唯一且非自增 ID 的公开主页标识，公开主页返回展示信息与已发布回答。

#### Scenario: 访问公开主页

* **WHEN** 任意访客访问 `/u/:username`
* **THEN** 系统返回昵称、头像、简介（可为空）与提问入口信息；主页不存在时返回 404

#### Scenario: 公开标识不暴露内部 ID

* **WHEN** 生成公开主页标识
* **THEN** 标识为用户名的公开 slug，不使用数据库自增主键

### Requirement: 提交问题

系统 SHALL 仅允许已登录用户向他人提问，支持实名与匿名，并保证提交幂等与频率限制。

#### Scenario: 实名提问

* **WHEN** 已登录用户向目标用户提交问题
* **THEN** 系统创建问题记录、记录提问者 ID、触发异步生成任务并返回提交成功

#### Scenario: 匿名提问

* **WHEN** 用户选择匿名提交
* **THEN** 平台保留提问者账号关联，但箱主端与公开接口均不返回提问者身份

#### Scenario: 未登录或目标不存在

* **WHEN** 未登录用户提交问题，或目标用户不存在
* **THEN** 系统分别返回未登录错误与 404，且不创建问题

#### Scenario: 重复提交

* **WHEN** 同一用户短时间内重复提交相同问题
* **THEN** 系统通过幂等机制避免创建重复问题记录

### Requirement: 异步生成回答（A4）

系统 SHALL 在问题创建后异步调用算法服务生成回答，并以状态机管理问题与回答状态。

#### Scenario: 生成成功进入待审核

* **WHEN** 算法服务返回回答
* **THEN** 系统保存 AI 原始回答，回答状态更新为 `awaiting_review`，问题状态更新为 `awaiting_review`

#### Scenario: 生成失败可重试

* **WHEN** 算法服务失败或超时
* **THEN** 问题记录保留、状态标记 `failed`，箱主可触发重试

#### Scenario: 进程重启后恢复

* **WHEN** 服务重启时存在 `pending` 或 `generating` 的问题
* **THEN** 系统在启动后重新入队这些任务，不遗留永久中间态

#### Scenario: AI 不得自动发布

* **WHEN** 回答生成完成
* **THEN** 回答不会出现在任何公开接口中，直到箱主显式发布

### Requirement: 回答审核与发布

系统 SHALL 允许箱主对本人提问箱中的回答执行直接发布、修改后发布、拒绝，并保证状态变更的原子性。

#### Scenario: 直接发布

* **WHEN** 箱主对待审核回答执行发布
* **THEN** 系统校验箱主身份与回答状态，更新为 `published` 并记录发布时间

#### Scenario: 修改后发布

* **WHEN** 箱主编辑回答内容后发布
* **THEN** 系统保留 AI 原始回答与最终发布内容两份数据，并记录修改时间

#### Scenario: 拒绝回答

* **WHEN** 箱主拒绝回答
* **THEN** 回答状态更新为 `rejected`，不出现在公开主页

#### Scenario: 并发与重复操作

* **WHEN** 同一回答被并发发布或重复提交
* **THEN** 系统使用条件更新确保只有一次生效，其余返回状态冲突错误

### Requirement: 公开回答列表

系统 SHALL 仅对外返回已发布且未删除的回答，按发布时间倒序并支持分页。

#### Scenario: 分页浏览

* **WHEN** 访客请求公开回答列表
* **THEN** 系统返回按发布时间倒序的分页数据，包含回答内容与发布时间

#### Scenario: 非公开内容不可见

* **WHEN** 回答处于生成中、待审核、已拒绝或已删除
* **THEN** 公开接口不返回该回答，且无法通过 ID 直接访问

### Requirement: 运营管理后台

系统 SHALL 提供独立的管理端入口与接口，覆盖用户、问题、回答、邀请码管理与操作日志。

#### Scenario: 管理员鉴权

* **WHEN** 非管理员访问 `/api/admin/*` 或管理端页面
* **THEN** 系统返回无权限错误或跳转管理端登录

#### Scenario: 用户管理

* **WHEN** 管理员查看用户列表并对违规账号执行限制
* **THEN** 系统更新账号状态，被限制账号无法执行受限操作

#### Scenario: 问题与回答管理

* **WHEN** 管理员删除违规问题或回答
* **THEN** 系统将其标记为已删除，公开主页不再展示；管理员删除不替代箱主的普通审核流程

#### Scenario: 邀请码管理

* **WHEN** 管理员创建、查看、停用邀请码
* **THEN** 系统返回明文邀请码仅在创建时展示一次，数据库仅保存安全存储值

#### Scenario: 操作可追溯

* **WHEN** 管理员执行任何管理操作
* **THEN** 系统记录操作人、操作时间、操作对象与操作类型，并可在日志页查询

### Requirement: 权限与安全

系统 SHALL 在后端对所有关键操作做权限校验，不依赖前端控制。

#### Scenario: 越权访问被拦截

* **WHEN** 用户查看他人问题、修改他人回答或发布他人提问箱中的回答
* **THEN** 系统返回无权限错误

#### Scenario: 隐私不外泄

* **WHEN** 任意接口返回数据
* **THEN** 公开接口不含提问者真实身份，私人会话消息无法通过公开接口访问

#### Scenario: 密码与邀请码安全存储

* **WHEN** 系统存储密码或邀请码
* **THEN** 密码使用 scrypt 加盐哈希，邀请码不存明文

### Requirement: 状态反馈与错误处理

系统 SHALL 使用统一错误码与统一响应结构，前端覆盖全部关键状态。

#### Scenario: 统一错误响应

* **WHEN** 接口发生错误
* **THEN** 响应包含错误码、可读消息与 `request_id`，便于排查

#### Scenario: 前端状态覆盖

* **WHEN** 用户操作任一流程
* **THEN** 前端正确呈现加载中、生成中、成功、失败、空数据、无权限、登录失效七类状态

### Requirement: 双主界面与状态保留

系统 SHALL 提供「培养 AI 分身」与「提问箱审核」两个主界面，左上角统一入口切换。

#### Scenario: 切换不丢输入

* **WHEN** 用户在培养界面输入未发送内容后切换到审核界面再切回
* **THEN** 未发送的输入内容与当前会话状态保持不变

#### Scenario: 未读提示

* **WHEN** 箱主存在待审核回答
* **THEN** 审核入口展示待审核数量提示

### Requirement: 容器化部署

系统 SHALL 提供 Docker 镜像构建与 compose 编排，使整套系统可一键启动并持久化数据。

#### Scenario: 一键启动

* **WHEN** 执行 `docker compose up -d`
* **THEN** 服务自动完成数据库迁移并启动，`/api/health` 返回正常，前端页面可访问

#### Scenario: 数据持久化

* **WHEN** 容器重启或重新构建
* **THEN** SQLite 数据文件保留在挂载卷中，用户、问题与回答数据不丢失

#### Scenario: 流式在反代下可用

* **WHEN** 通过 nginx 反代访问聊天流式接口
* **THEN** SSE 事件正常增量到达，不被缓冲成一次性返回

## MODIFIED Requirements

无（新建项目）。

## REMOVED Requirements

无。

## 视觉方向约束

界面避免通用 AI 产品观感（紫色渐变、发光卡片、居中大标题模板）。采用信笺/信箱隐喻：暖白纸面底色、墨色正文、单一克制强调色，标题使用衬线体、正文使用无衬线体，列表与对话以细线与留白区分层级。运营后台沿用同一套令牌，保持克制。

## 不在本次范围

* 真实算法服务联调（保留 HTTP Provider 与配置项）
* 邮件/短信通知（未读提示通过前端轮询实现）
* 记忆算法、人格建模、推荐算法、多 Agent、数据分析报告
* 语音与视频交互
* 自动化 CI/CD 与 GitHub 仓库初始化（环境未安装 git/gh）

## 风险

| 风险                    | 影响             | 应对                           |
| --------------------- | -------------- | ---------------------------- |
| Node/npm 不在 PATH      | 无法安装依赖、无法运行与测试 | 阶段 0 开始前确认并修复                |
| 本机无 Docker            | 容器构建与启动无法本地验证  | 阶段 6 需在具备 Docker 的环境验收       |
| better-sqlite3 无预编译产物 | 安装失败           | 改用内置 `node:sqlite` 并在 db 层适配 |
| 算法服务未就绪               | 无法验证真实生成质量     | Mock 先行，接口契约固定后切换            |
| SSE 在反代下被缓冲           | 前端看不到增量        | nginx 关闭 buffering，阶段 6 实测   |
