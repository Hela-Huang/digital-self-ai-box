import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/client.js';
import { AUTH_COOKIE_NAME } from '../hooks/auth.js';
import { loginSchema, registerSchema } from '../lib/schemas.js';
import { signToken } from '../lib/token.js';
import { parseInput } from '../lib/validation.js';
import { loginWithPassword, registerWithInvite } from '../services/auth.js';
import type { PublicUser } from '../services/users.js';

interface AuthRoutesOptions {
  db: Database;
  config: AppConfig;
}

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (app, options) => {
  const { db } = options;
  const appConfig = options.config;

  function cookieOptions(): {
    path: string;
    httpOnly: boolean;
    sameSite: 'lax';
    secure: boolean;
  } {
    return {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: appConfig.cookieSecure,
    };
  }

  function issueSession(reply: FastifyReply, user: PublicUser): void {
    const token = signToken(
      {
        sub: user.id,
        role: user.role,
        exp: Math.floor(Date.now() / 1000) + appConfig.tokenTtlSeconds,
      },
      appConfig.jwtSecret,
    );
    reply.setCookie(AUTH_COOKIE_NAME, token, {
      ...cookieOptions(),
      maxAge: appConfig.tokenTtlSeconds,
    });
  }

  app.post(
    '/api/auth/register',
    {
      config: {
        rateLimit: {
          max: appConfig.rateLimitRegisterMax,
          timeWindow: appConfig.rateLimitRegisterWindowMs,
          groupId: 'auth:register',
        },
      },
    },
    async (request, reply) => {
      const input = parseInput(registerSchema, request.body);
      const user = await registerWithInvite(db, {
        username: input.username,
        password: input.password,
        inviteCode: input.invite_code,
        nickname: input.nickname,
      });

      issueSession(reply, user);
      return reply.code(201).send({ data: { user } });
    },
  );

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: appConfig.rateLimitLoginMax,
          timeWindow: appConfig.rateLimitLoginWindowMs,
          groupId: 'auth:login',
        },
      },
    },
    async (request, reply) => {
      const input = parseInput(loginSchema, request.body);
      const user = await loginWithPassword(db, input.username, input.password);

      issueSession(reply, user);
      return reply.send({ data: { user } });
    },
  );

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(AUTH_COOKIE_NAME, cookieOptions());
    return reply.send({ data: { ok: true } });
  });
};
