# AI-Box（Digital Self V1.0）

AI 数字分身与双向提问箱。用户与自己的 AI 分身持续交流，让它逐渐了解自己的经历、观点和表达方式；每位用户拥有专属提问箱，其他人可实名或匿名提问。AI 分身生成回答草稿，**只有经过箱主确认的回答才会公开发布**。

## 功能概览

| 模块 | 内容 |
|---|---|
| 账号 | 邀请码注册、登录/退出、个人资料 |
| AI 分身培养 | 会话管理、流式对话（SSE）、用户纠正、AI 主动引导 |
| 提问箱 | 公开主页 `/u/:username`、提问页 `/u/:username/ask`、实名/匿名提问、问题列表 |
| 回答审核 | 直接发布、修改后发布、拒绝、重新生成 |
| 个人主页 | 展示已发布的历史回答（未审核/已拒绝/已删除不可见） |
| 运营后台 | `/admin/login`，用户/问题/回答/邀请码/操作日志管理 |

## 技术栈

- **后端**：Fastify 5 + TypeScript + Zod + Drizzle ORM + SQLite（better-sqlite3，WAL）
- **前端**：React 19 + Vite 8 + Tailwind CSS v4 + React Router + TanStack Query
- **算法对接**：统一生成接口，场景 A1–A5；内置 `mock` 实现，可切换 `http` 调用真实算法服务
- **容器化**：Docker 多阶段构建 + nginx（静态托管 + `/api` 反代，SSE 不缓冲）+ docker compose

## 目录结构

```
server/                  后端：routes / services / jobs / ai / db（schema、migrate、backup）
  drizzle/               迁移 SQL 与快照
  tests/                 Vitest 测试
web/                     前端：features / design / api
  nginx.conf             容器内 nginx 站点配置
scripts/verify-container.ps1   容器化端到端验收脚本
docker-compose.yml       server + web 编排，具名卷 ai-box-data / ai-box-backups
.trae/specs/build-ai-box-mvp/   规格、任务与验收清单
```

## 本地开发

要求 Node >= 22。

```bash
npm install
cp .env.example .env        # 按需修改；不创建也能用默认值跑起来
npm run db:migrate          # 建库并执行迁移
npm run invite:create -- --count 3   # 生成邀请码（明文仅输出一次，库中只存哈希）
npm run dev                 # server: http://localhost:3001  web: http://localhost:5173
```

前端开发服务器会把 `/api` 代理到 `http://localhost:3001`。

### 常用命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 同时启动后端与前端 |
| `npm run build` | 构建 server 与 web |
| `npm run test` | 运行测试套件 |
| `npm run db:migrate` | 执行数据库迁移 |
| `npm run db:backup` | SQLite 在线备份（`VACUUM INTO`，不停服） |
| `npm run invite:create -- --count N [--expires 2026-12-31]` | 生成邀请码 |
| `npm run admin:grant -- --username <账号>` | 把已有用户提升为管理员（幂等） |

管理员从 `/admin/login` 进入后台。

## 容器化部署

```bash
docker compose up -d --build
# 入口：http://localhost:8080 （可用 WEB_PORT 覆盖）
```

- `server` 不对外暴露端口，只在 compose 网络内被 `web` 的 nginx 反代；容器 entrypoint 先执行迁移再启动。
- 数据卷：`ai-box-data` → `/data`（SQLite 固定为 `/data/ai-box.db`）；`ai-box-backups` → `/app/server/backups`。
- 环境变量：compose 读取仓库根目录 `.env`，未设置的项使用 `docker-compose.yml` 中的默认值（与 `server/src/config.ts` 一致）。完整清单见 `.env.example`。

### 备份与恢复

```bash
# 备份（运行镜像不含 tsx 与 src，容器内用编译产物）
docker compose exec server node dist/db/backup.js
docker compose cp server:/app/server/backups ./backups   # 导出到宿主机

# 恢复
docker compose stop server
# 删除 ai-box.db 及 -wal / -shm 后，用备份覆盖 /data/ai-box.db
docker compose cp ./backups/<备份文件>.db server:/data/ai-box.db
docker compose run --rm --no-deps -T --user root server sh -c "chown node:node /data/ai-box.db"
docker compose start server
```

> 从宿主机 `docker cp` 写入的文件是 root 属主，必须修正为 `node:node`，否则 SQLite 无写权限。

### 容器化验收

```bash
powershell -ExecutionPolicy Bypass -File scripts\verify-container.ps1
```

覆盖：镜像构建 → 启动 → 健康检查 → 数据卷 → 邀请码 → 注册 → SSE 增量（确认反代未缓冲）→ 重启后登录（持久化）→ 前端可达。

若本机无法访问 Docker Hub，可指定镜像源（脚本会预拉基础镜像并覆盖 Dockerfile 前端镜像，不改动 Dockerfile 与 compose）：

```bash
REGISTRY_MIRROR=docker.m.daocloud.io powershell -ExecutionPolicy Bypass -File scripts\verify-container.ps1
```

也可在 Docker Desktop → Settings → Docker Engine 中配置 `registry-mirrors` 永久生效。

## 算法服务对接

`AI_PROVIDER=mock` 使用内置拟真回复（流式分段、可注入 `[[mock:fail]]` / `[[mock:timeout]]` / `[[mock:empty]]`）；`AI_PROVIDER=http` 时由后端调用 `AI_SERVICE_URL` 指定的统一生成接口，场景标识：

| 场景 | 说明 |
|---|---|
| A1 | 用户主动向分身提问 |
| A2 | 用户纠正分身回答 |
| A3 | 与分身自由聊天 |
| A4 | 他人向用户的分身提问（进入待审核，不自动发布） |
| A5 | AI 主动引导培养 |

前端不直接调用算法服务，所有请求由后端代理。

## 注意事项

- 生产环境必须替换 `JWT_SECRET`；经 nginx/HTTPS 部署时设 `COOKIE_SECURE=true`，否则浏览器不会发送登录 Cookie。
- 反代部署保持 `TRUST_PROXY=true`，否则限流会按代理 IP 计数；本地直连设为 `false`。
- 容器内 `PORT` 请保持 3001（nginx 上游固定为 `http://server:3001`）。
- `better-sqlite3` 在 linux-musl + Node 26 下需源码编译，两个 Dockerfile 的 builder 阶段已安装 `python3/make/g++`（runtime 镜像不含）。
- 公开主页不得暴露提问者真实身份；匿名仅对箱主隐藏，平台保留账号关联。
