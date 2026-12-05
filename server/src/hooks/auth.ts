import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Database } from '../db/client.js';
import { AppError } from '../lib/errors.js';
import { verifyToken } from '../lib/token.js';
import { type PublicUser, findUserById, toPublicUser } from '../services/users.js';

/** 登录态 Cookie 名称，前后端统一 */
export const AUTH_COOKIE_NAME = 'ai_box_token';

declare module 'fastify' {
  interface FastifyRequest {
    /** 由 requireAuth 系列钩子填充；未登录为 null */
    user: PublicUser | null;
  }
  interface FastifyInstance {
    requireAuth: preHandlerHookHandler;
    requireAdmin: preHandlerHookHandler;
    requireActiveUser: preHandlerHookHandler;
  }
}

export interface AuthHookDeps {
  db: Database;
  jwtSecret: string;
}

export interface AuthHooks {
  requireAuth: preHandlerHookHandler;
  requireAdmin: preHandlerHookHandler;
  requireActiveUser: preHandlerHookHandler;
}

/**
 * 鉴权钩子。三个钩子都可独立使用：内部先保证已登录（同一请求内只查库一次），
 * 再按需校验角色与账号状态。
 */
export function createAuthHooks(deps: AuthHookDeps): AuthHooks {
  async function authenticate(request: FastifyRequest): Promise<PublicUser> {
    if (request.user) {
      return request.user;
    }

    const token = request.cookies[AUTH_COOKIE_NAME];
    if (typeof token !== 'string' || token.length === 0) {
      throw new AppError('AUTH_REQUIRED');
    }

    const payload = verifyToken(token, deps.jwtSecret);
    if (!payload) {
      throw new AppError('AUTH_REQUIRED');
    }

    // 每次请求都回查用户，角色与状态变更即时生效
    const row = findUserById(deps.db, payload.sub);
    if (!row) {
      throw new AppError('AUTH_REQUIRED');
    }

    const user = toPublicUser(row);
    request.user = user;
    return user;
  }

  const requireAuth: preHandlerHookHandler = async (request) => {
    await authenticate(request);
  };

  const requireActiveUser: preHandlerHookHandler = async (request) => {
    const user = await authenticate(request);
    if (user.status !== 'active') {
      throw new AppError('FORBIDDEN', '账号已被限制，无法执行该操作');
    }
  };

  const requireAdmin: preHandlerHookHandler = async (request) => {
    const user = await authenticate(request);
    if (user.role !== 'admin') {
      throw new AppError('FORBIDDEN', '需要管理员权限');
    }
  };

  return { requireAuth, requireAdmin, requireActiveUser };
}
