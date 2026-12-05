# Tasks

> 执行规则：按阶段推进，每个阶段完成后停下交付并附验收方式，用户确认后再进入下一阶段。阶段内无依赖的任务可并行交给不同子代理。

## 阶段 0：工程骨架与数据底座

- [x] Task 0.1: 确认工具链并搭建 monorepo 骨架
  - [x] 确认 `node`、`npm` 在 PATH 中可用（当前探测不到，需先定位安装位置并修复）
  - [x] 创建根 `package.json`（npm workspaces：`server`、`web`），提供 `dev`、`build`、`test`、`db:migrate`、`db:backup`、`invite:create` 脚本
  - [x] 初始化 `server`（Fastify 5 + TypeScript + Zod + tsx）与 `web`（Vite + React + TypeScript + Tailwind v4）工程，依赖取安装时最新稳定版
  - [x] 配置 Vite 开发代理（`/api` → `http://localhost:3001`）、`.env.example`、统一环境变量解析（`config.ts`）

- [x] Task 0.2: 数据库 schema、迁移与连接
  - [x] 安装 `better-sqlite3` + `drizzle-orm` + `drizzle-kit`；若无预编译产物，改用内置 `node:sqlite` 并在 `server/src/db` 做薄适配
  - [x] 定义 `users`、`invitation_codes`、`personas`、`conversations`、`messages`、`questions`、`answers`、`operation_logs`、`request_dedup` 表与索引（字段对齐 spec 第四节）
  - [x] 开启外键与 WAL；实现 `db:migrate`、`db:backup`（SQLite 在线备份）
  - [x] 实现 `GET /api/health`（含数据库连通性检查）
  - [x] 单元测试：唯一约束、状态字段默认值、外键级联、迁移可重复执行

**阶段 0 验收门**：`npm run db:migrate` 成功；`GET /api/health` 返回正常；测试通过。

## 阶段 1：账号、邀请码与认证

- [x] Task 1.1: 认证基础设施
  - [x] scrypt 密码哈希与校验（`node:crypto`）
  - [x] HMAC-SHA256 Token 签发/校验（含 `sub`、`role`、`exp`），httpOnly + SameSite=Lax Cookie
  - [x] `requireAuth`、`requireAdmin` 钩子；统一错误结构（`code`、`message`、`request_id`）与 `X-Request-Id` 透传
  - [x] 限流配置：登录、注册独立阈值

- [x] Task 1.2: 注册、登录与个人资料接口
  - [x] `POST /api/auth/register`：校验邀请码、账号与密码规则；单事务内创建用户 + 标记邀请码已使用 + 创建 persona + 初始化提问箱；返回登录态
  - [x] `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/users/me`、`PATCH /api/users/me`
  - [x] 邀请码 CLI：`npm run invite:create -- --count N --expires DATE`，明文仅终端输出，数据库存哈希
  - [x] 接口测试：有效码注册、重复使用、停用/过期码、账号密码不合规、登录失败统一错误、限流触发

- [x] Task 1.3: 前端登录注册页
  - [x] 路由与守卫（`/login`、`/register`、受保护路由）、API 客户端与 401 处理
  - [x] 注册表单：账号、密码、确认密码、邀请码；密码规则实时校验并以颜色区分
  - [x] 登录表单、错误提示、登录后跳转、退出登录
  - [x] 建立设计令牌与基础组件（信笺/信箱视觉方向，不用紫色渐变等通用 AI 观感）

**阶段 1 验收门**：接口测试通过；浏览器实测注册 → 登录 → 登出闭环。

## 阶段 2：算法适配层与分身培养（含流式）

- [x] Task 2.1: 算法适配层
  - [x] 定义 `AiProvider` 接口（`generate` 与 `stream`）与 A1–A5 请求/响应类型（对齐《算法接口需求说明书》）
  - [x] `MockProvider`：按场景生成拟真回复；支持注入延迟、超时、失败、空内容；按 `request_id` 去重（`request_dedup`）
  - [x] `HttpProvider`：按 `AI_SERVICE_URL` 调用真实服务；`AI_PROVIDER=mock|http` 切换
  - [x] 上下文超长截断策略；统一错误码映射
  - [x] 单元测试：五类场景请求组装、A4 `owner_user_id` 为箱主、错误码映射、去重与重试

- [x] Task 2.2: 会话与消息接口
  - [x] `POST /api/persona/sessions`、`GET /api/persona/sessions`、`GET /api/persona/sessions/:id/messages`（严格归属校验）
  - [x] `POST /api/persona/chat`（SSE）：用户消息先落库 → `meta`/`delta`/`done`/`error` 事件 → AI 消息落库；中断时标记失败并保留已生成片段
  - [x] `POST /api/persona/chat/sync`：非流式回退，行为与流式一致
  - [x] `POST /api/persona/correction`（A2，SSE）：校验消息归属；新消息通过 `reply_to_message_id` 关联原消息，不覆盖
  - [x] `POST /api/persona/messages/:id/regenerate`：保留历史版本
  - [x] `POST /api/persona/guide`（A5）：会话无 AI 消息时生成引导；已有则不重复触发
  - [x] 接口测试：正常对话、生成失败保留输入、越权访问、纠正不覆盖、重新生成保留历史、流式事件序列正确

- [x] Task 2.3: 培养界面前端
  - [x] 主界面框架与左上角模式切换入口（培养 / 审核），切换保留未发送输入与会话状态
  - [x] 消息列表、历史加载、首次进入触发引导、SSE 增量渲染与生成中状态
  - [x] 发送消息、失败重试、纠正入口、重新生成入口
  - [x] 审核入口待审核数量提示（15s 轮询，页面隐藏时暂停）
  - [x] 个人专属链接查看与复制入口

**阶段 2 验收门**：接口测试通过；浏览器实测引导 → 对话（流式）→ 纠正 → 重新生成 → 失败重试。

## 阶段 3：提问箱、公开主页与异步生成

- [x] Task 3.1: 公开主页与提问提交
  - [x] `GET /api/public/users/:username`（昵称/头像/简介/提问入口，不存在 404）与 `GET /api/public/users/:username/answers`（仅 `published` 且未删除，倒序分页）
  - [x] `POST /api/questions`：必须登录；校验目标用户与内容长度；支持 `is_anonymous`；`Idempotency-Key` 幂等；限流
  - [x] 匿名处理：数据库保留 `asker_user_id`，箱主端与公开接口不返回提问者身份
  - [x] 接口测试：实名/匿名提问、未登录、目标不存在、重复提交、公开列表过滤非发布内容

- [x] Task 3.2: 异步生成任务（A4）
  - [x] 进程内队列与问题/回答状态机（`pending → generating → awaiting_review | failed`）
  - [x] 任务执行：调用 A4（`owner_user_id` 恒为箱主）、保存 `ai_content`、更新状态；异常标记 `failed` 并保留问题
  - [x] 启动恢复：把 `pending`/`generating` 记录重新入队
  - [x] `POST /api/questions/:id/answer/regenerate`：重新生成后仍为 `awaiting_review`，不影响已发布内容
  - [x] 测试：生成成功、生成失败与重试、进程重启恢复、生成结果不自动公开

- [x] Task 3.3: 公开主页与提问页前端
  - [x] `/u/:username`：昵称、头像、简介、提问入口、历史公开回答（分页与空状态）
  - [x] `/u/:username/ask`：问题输入、匿名开关、提交；未登录引导登录；提交失败保留输入
  - [x] 桌面与移动端适配

**阶段 3 验收门**：接口测试通过；浏览器实测他人实名/匿名提问、主页展示、生成失败重试。

## 阶段 4：回答审核与发布

- [x] Task 4.1: 审核接口
  - [x] `GET /api/questions/inbox`（含生成与审核状态、待审核数量）、`GET /api/questions/:id`、`GET /api/questions/:id/answer`
  - [x] `POST /api/questions/:id/answer/publish`：箱主 + 状态前置校验 + 条件更新防并发
  - [x] `PATCH /api/questions/:id/answer`：修改后发布，保留 `ai_content` 与 `final_content`，记录修改时间
  - [x] `POST /api/questions/:id/answer/reject`：拒绝后不可再发布
  - [x] 测试：越权操作、重复发布、已拒绝后发布、并发发布仅一次生效（其余返回状态冲突）

- [x] Task 4.2: 审核界面前端
  - [x] 问题列表（内容、时间、匿名标识、生成状态、审核状态）与问题详情
  - [x] AI 回答展示与三种操作：直接发布、修改后发布、拒绝；操作后状态刷新
  - [x] 生成失败时的重试入口与状态反馈
  - [x] 状态覆盖：加载中、生成中、成功、失败、空数据、无权限、登录失效

**阶段 4 验收门**：接口测试通过；浏览器实测三种审核操作与公开主页结果。

## 阶段 5：运营管理后台

- [x] Task 5.1: 管理接口与日志
  - [x] `GET /api/admin/users`、`PATCH /api/admin/users/:id`（状态限制，被限制账号无法执行受限操作）
  - [x] `GET /api/admin/questions`、`DELETE /api/admin/questions/:id`、`GET /api/admin/answers`、`DELETE /api/admin/answers/:id`（标记删除，公开主页不再展示）
  - [x] `GET /api/admin/invitations`、`POST /api/admin/invitations`、`PATCH /api/admin/invitations/:id`（明文仅创建时返回一次）
  - [x] `GET /api/admin/logs`；所有管理操作写入 `operation_logs`
  - [x] 全部管理接口强制管理员校验；测试：非管理员访问被拒、删除后公开接口不可见、日志留痕完整

- [x] Task 5.2: 管理端前端
  - [x] `/admin/login` 与管理端路由守卫（独立入口）
  - [x] 用户管理、问题管理、回答管理、邀请码管理、操作日志五个页面
  - [x] 与用户端共用设计令牌，保持克制风格

**阶段 5 验收门**：接口测试通过；浏览器实测五类管理能力与日志追溯。

## 阶段 6：容器化与端到端验收

- [x] Task 6.1: 容器化
  - [x] `server/Dockerfile` 多阶段构建，非 root 运行，entrypoint 先迁移再启动
  - [x] `web/Dockerfile` 构建静态产物 + `nginx.conf`（`/api` 反代，SSE 关闭 `proxy_buffering`）
  - [x] `docker-compose.yml`：`server` + `web`、SQLite 具名卷、健康检查与依赖顺序、环境变量注入
  - [ ] 在具备 Docker 的环境执行 `docker compose up -d` 并验证健康检查、数据持久化（重启后数据不丢）、SSE 增量到达（本机无 Docker，仅完成静态校验）

- [x] Task 6.2: 端到端验收
  - [x] 运行全部后端测试并修复失败用例
  - [x] 浏览器走通完整闭环：注册 → 登录 → 培养（引导/流式对话/纠正/重新生成）→ 他人提问（实名与匿名）→ 审核（发布/修改发布/拒绝）→ 公开主页展示
  - [x] 验证权限与隐私：未登录访问、越权访问、匿名身份不外泄、未审核内容不公开
  - [x] 验证异常与边界：邀请码无效、生成失败重试、重复提交、并发发布、登录失效、限流
  - [x] 修复实测问题并复测

- [x] Task 6.3: 交付说明
  - [x] 整理启动步骤、环境变量、邀请码生成方式、算法服务切换方式、备份方式
  - [x] 汇总 V1.0 验收结果与遗留事项

**阶段 6 验收门**：容器化环境完整闭环实测通过；交付说明齐备。

# Task Dependencies

- 阶段 0 内：Task 0.2 依赖 Task 0.1
- Task 1.1 依赖 Task 0.2；Task 1.2 依赖 Task 1.1；Task 1.3 依赖 Task 1.2
- Task 2.1 依赖 Task 0.2；Task 2.2 依赖 Task 1.2、Task 2.1；Task 2.3 依赖 Task 2.2
- Task 3.1 依赖 Task 1.2；Task 3.2 依赖 Task 2.1、Task 3.1；Task 3.3 依赖 Task 3.1
- Task 4.1 依赖 Task 3.2；Task 4.2 依赖 Task 4.1
- Task 5.1 依赖 Task 4.1；Task 5.2 依赖 Task 5.1
- Task 6.1 依赖阶段 1–5 全部接口；Task 6.2 依赖 Task 6.1；Task 6.3 依赖 Task 6.2

可并行：Task 2.1 与 Task 1.x 可并行；Task 3.1 与 Task 2.2 可并行；Task 5.2 与 Task 6.1 可并行；各阶段前端任务在对应后端接口就绪后与后续后端任务并行。
