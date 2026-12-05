# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# AI-Box server（Fastify + SQLite）
# 构建上下文必须是仓库根：npm workspaces 需要根 package.json 与 package-lock.json
#   docker build -f server/Dockerfile -t ai-box-server .
# ---------------------------------------------------------------------------

# ------------------------------ builder ------------------------------------
FROM node:26-alpine AS builder
WORKDIR /app

# 先只拷贝清单文件，最大化利用镜像层缓存
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

# better-sqlite3 在 linux-musl + Node 26 下没有可用的预编译产物，npm 会回退到
# node-gyp 源码编译，因此 builder 阶段需要 python3/make/g++（仅构建期，runtime 不含）
RUN apk add --no-cache python3 make g++ \
  && npm ci --no-audit --no-fund

COPY server ./server
RUN npm run build --workspace server

# 只保留生产依赖，供 runtime 阶段复制
RUN npm prune --omit=dev

# ------------------------------ runtime ------------------------------------
FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# node_modules 与编译产物；migrate.ts 按 serverRoot/drizzle 定位迁移 SQL，必须随镜像发布
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/server/package.json ./server/package.json
COPY --from=builder --chown=node:node /app/server/dist ./server/dist
COPY --from=builder --chown=node:node /app/server/drizzle ./server/drizzle

# /data 是 SQLite 具名卷的挂载点（空卷首次挂载会继承此目录的属主）；
# backups 是 db:backup 的默认输出目录。两者都需对 node 用户可写
RUN mkdir -p /data /app/server/backups \
  && chown -R node:node /data /app/server/backups

USER node
WORKDIR /app/server

EXPOSE 3001

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '3001') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# 先迁移再启动：迁移可重复执行（Drizzle 在库内记录已应用的迁移），index.js 启动时还会再跑一次
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/index.js"]
