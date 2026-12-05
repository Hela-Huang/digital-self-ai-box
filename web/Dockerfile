# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# AI-Box web（React SPA 静态产物 + nginx）
# 构建上下文必须是仓库根：npm workspaces 需要根 package.json 与 package-lock.json
#   docker build -f web/Dockerfile -t ai-box-web .
# ---------------------------------------------------------------------------

# ------------------------------ builder ------------------------------------
FROM node:26-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

# 根目录 npm ci 会一并安装 server 工作区依赖，其中 better-sqlite3 在 linux-musl +
# Node 26 下需 node-gyp 源码编译，因此 builder 阶段需要 python3/make/g++（仅构建期）
RUN apk add --no-cache python3 make g++ \
  && npm ci --no-audit --no-fund

COPY web ./web
# tsc --noEmit && vite build
RUN npm run build --workspace web

# ------------------------------ runtime ------------------------------------
FROM nginx:alpine AS runtime

# 替换默认站点配置：SPA 回退 + /api 反代（关闭缓冲以支持 SSE）
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/web/dist /usr/share/nginx/html

EXPOSE 80
