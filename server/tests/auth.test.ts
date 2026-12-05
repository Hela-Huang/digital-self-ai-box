import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import { invitationCodes, personas, users } from '../src/db/schema.js';
import { findInvitationByCode } from '../src/services/invitations.js';
import { type TempDatabase, createTempDatabase, seedInvite, testConfig } from './helpers.js';

let temp: TempDatabase;
let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  temp = createTempDatabase();
  db = temp.connection.db;
  app = await buildApp({ connection: temp.connection, logger: false, config: testConfig() });
});

afterEach(async () => {
  await app.close();
  temp.cleanup();
});

interface CookieCarrier {
  headers: Record<string, unknown>;
}

function register(payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/api/auth/register', payload });
}

function login(payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload });
}

/** 取出登录态 Cookie 的 `name=value` 部分，用于后续请求 */
function sessionCookie(response: CookieCarrier): string {
  const raw = response.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first).split(';')[0] as string;
}

function setCookieHeader(response: CookieCarrier): string {
  const raw = response.headers['set-cookie'];
  return (Array.isArray(raw) ? raw.join(' | ') : String(raw)) as string;
}

describe('POST /api/auth/register', () => {
  it('有效邀请码注册成功，且事务副作用齐全', async () => {
    const code = seedInvite(db);

    const response = await register({ username: 'alice', password: 'password1', invite_code: code });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['user']);
    expect(body.data.user).toEqual({
      id: expect.stringMatching(/^usr_/),
      username: 'alice',
      nickname: 'alice',
      avatar: null,
      bio: null,
      role: 'user',
      status: 'active',
      created_at: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(body.data.user.created_at))).toBe(false);

    const cookie = setCookieHeader(response);
    expect(cookie).toContain('ai_box_token=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');

    const invite = findInvitationByCode(db, code);
    expect(invite?.status).toBe('used');
    expect(invite?.usedBy).toBe(body.data.user.id);
    expect(invite?.usedAt).toBeInstanceOf(Date);

    const persona = db
      .select()
      .from(personas)
      .where(eq(personas.ownerUserId, body.data.user.id))
      .get();
    expect(persona?.status).toBe('active');

    const me = await app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: { cookie: sessionCookie(response) },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user).toEqual(body.data.user);
  });

  it('昵称可选，传入时按传入值保存', async () => {
    const code = seedInvite(db);

    const response = await register({
      username: 'alice',
      password: 'password1',
      invite_code: code,
      nickname: '爱丽丝',
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().data.user.nickname).toBe('爱丽丝');
  });

  it('同一邀请码重复注册失败且不产生脏数据', async () => {
    const code = seedInvite(db);
    await register({ username: 'alice', password: 'password1', invite_code: code });

    const response = await register({ username: 'bob', password: 'password2', invite_code: code });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVITE_USED');
    expect(db.select().from(users).all()).toHaveLength(1);
    expect(db.select().from(personas).all()).toHaveLength(1);
  });

  it('停用、过期、不存在的邀请码分别返回明确错误码', async () => {
    const disabled = seedInvite(db, { status: 'disabled' });
    const expired = seedInvite(db, { expiresAt: new Date(Date.now() - 60_000) });

    const disabledResponse = await register({
      username: 'alice',
      password: 'password1',
      invite_code: disabled,
    });
    const expiredResponse = await register({
      username: 'bob',
      password: 'password2',
      invite_code: expired,
    });
    const invalidResponse = await register({
      username: 'carol',
      password: 'password3',
      invite_code: 'ABCD-EFGH-IJKL',
    });

    expect(disabledResponse.statusCode).toBe(400);
    expect(disabledResponse.json().error.code).toBe('INVITE_DISABLED');
    expect(expiredResponse.statusCode).toBe(400);
    expect(expiredResponse.json().error.code).toBe('INVITE_EXPIRED');
    expect(invalidResponse.statusCode).toBe(400);
    expect(invalidResponse.json().error.code).toBe('INVITE_INVALID');

    expect(db.select().from(users).all()).toHaveLength(0);
    expect(db.select().from(personas).all()).toHaveLength(0);
    expect(db.select().from(invitationCodes).all()).toHaveLength(2);
  });

  it('邀请码忽略大小写与分隔符', async () => {
    const code = seedInvite(db);

    const response = await register({
      username: 'alice',
      password: 'password1',
      invite_code: ` ${code.toLowerCase().replace(/-/g, ' ')} `,
    });

    expect(response.statusCode).toBe(201);
  });

  it('账号与密码不合规返回字段级 details', async () => {
    const code = seedInvite(db);

    const response = await register({ username: 'Al', password: 'abcdefgh', invite_code: code });
    const body = response.json();

    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.fields.username).toBeTruthy();
    expect(body.error.details.fields.password).toBeTruthy();
    expect(db.select().from(users).all()).toHaveLength(0);
  });

  it('昵称超长与邀请码缺失均为校验错误', async () => {
    const code = seedInvite(db);

    const longNickname = await register({
      username: 'alice',
      password: 'password1',
      invite_code: code,
      nickname: 'x'.repeat(31),
    });
    const noInvite = await register({ username: 'bob', password: 'password2' });

    expect(longNickname.json().error.details.fields.nickname).toBeTruthy();
    expect(noInvite.json().error.details.fields.invite_code).toBeTruthy();
  });

  it('用户名重复返回 USERNAME_TAKEN 且不消耗邀请码', async () => {
    const first = seedInvite(db);
    const second = seedInvite(db);
    await register({ username: 'alice', password: 'password1', invite_code: first });

    const response = await register({
      username: 'alice',
      password: 'password2',
      invite_code: second,
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('USERNAME_TAKEN');
    expect(findInvitationByCode(db, second)?.status).toBe('available');
    expect(db.select().from(users).all()).toHaveLength(1);
  });

  it('邀请码并发重复使用只有一个成功', async () => {
    const code = seedInvite(db);

    const [first, second] = await Promise.all([
      register({ username: 'alice', password: 'password1', invite_code: code }),
      register({ username: 'bob', password: 'password2', invite_code: code }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 400]);
    const failed = first.statusCode === 400 ? first : second;
    expect(failed.json().error.code).toBe('INVITE_USED');
    expect(db.select().from(users).all()).toHaveLength(1);
    expect(db.select().from(personas).all()).toHaveLength(1);
    expect(findInvitationByCode(db, code)?.status).toBe('used');
  });
});

describe('POST /api/auth/login', () => {
  async function seedUser(): Promise<void> {
    const code = seedInvite(db);
    await register({ username: 'alice', password: 'password1', invite_code: code });
  }

  it('登录成功返回用户信息与登录态', async () => {
    await seedUser();

    const response = await login({ username: 'alice', password: 'password1' });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.user.username).toBe('alice');
    expect(setCookieHeader(response)).toContain('ai_box_token=');
  });

  it('账号不存在与密码错误返回同一个错误', async () => {
    await seedUser();

    const wrongPassword = await login({ username: 'alice', password: 'password2' });
    const unknownUser = await login({ username: 'nobody', password: 'password1' });

    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownUser.statusCode).toBe(401);
    expect(wrongPassword.json().error.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect(unknownUser.json().error.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect(unknownUser.json().error.message).toBe(wrongPassword.json().error.message);
    expect(unknownUser.json().error).not.toHaveProperty('details');
    expect(setCookieHeader(unknownUser)).not.toContain('ai_box_token');
  });
});

describe('POST /api/auth/logout', () => {
  it('登出后清除 Cookie 且 /api/users/me 返回 401', async () => {
    const code = seedInvite(db);
    const registered = await register({ username: 'alice', password: 'password1', invite_code: code });
    const cookie = sessionCookie(registered);

    const before = await app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: { cookie },
    });
    expect(before.statusCode).toBe(200);

    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout' });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toEqual({ data: { ok: true } });
    const cleared = setCookieHeader(logout);
    expect(cleared).toContain('ai_box_token=');
    expect(cleared).toContain('Expires=Thu, 01 Jan 1970');

    const after = await app.inject({ method: 'GET', url: '/api/users/me' });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('GET /api/users/me', () => {
  it('未登录返回 AUTH_REQUIRED 与统一错误结构', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/users/me' });
    const body = response.json();

    expect(response.statusCode).toBe(401);
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('AUTH_REQUIRED');
    expect(typeof body.error.message).toBe('string');
    expect(body.error.request_id).toBe(response.headers['x-request-id']);
  });

  it('篡改的 Token 返回 AUTH_REQUIRED', async () => {
    const code = seedInvite(db);
    const registered = await register({ username: 'alice', password: 'password1', invite_code: code });
    const cookie = sessionCookie(registered);

    const response = await app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: { cookie: `${cookie}x` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('PATCH /api/users/me', () => {
  async function loginAsAlice(): Promise<string> {
    const code = seedInvite(db);
    const registered = await register({ username: 'alice', password: 'password1', invite_code: code });
    return sessionCookie(registered);
  }

  it('更新昵称、头像与简介并落库', async () => {
    const cookie = await loginAsAlice();

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie },
      payload: { nickname: '爱丽丝', avatar: 'https://example.com/a.png', bio: '你好' },
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.data.user).toMatchObject({
      username: 'alice',
      nickname: '爱丽丝',
      avatar: 'https://example.com/a.png',
      bio: '你好',
    });

    const stored = db.select().from(users).where(eq(users.username, 'alice')).get();
    expect(stored?.nickname).toBe('爱丽丝');
    expect(stored?.avatar).toBe('https://example.com/a.png');
    expect(stored?.bio).toBe('你好');
  });

  it('空串视为清空，未传字段保持不变', async () => {
    const cookie = await loginAsAlice();
    await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie },
      payload: { avatar: 'https://example.com/a.png', bio: '你好' },
    });

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie },
      payload: { avatar: '', bio: '' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.user).toMatchObject({ avatar: null, bio: null, nickname: 'alice' });
  });

  it('字段不合法返回字段级 details', async () => {
    const cookie = await loginAsAlice();

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie },
      payload: { nickname: '', avatar: 'ftp://example.com/a.png', bio: 'x'.repeat(301) },
    });
    const body = response.json();

    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.fields.nickname).toBeTruthy();
    expect(body.error.details.fields.avatar).toBeTruthy();
    expect(body.error.details.fields.bio).toBeTruthy();
  });

  it('未登录无法更新', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      payload: { nickname: '爱丽丝' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });

  it('受限账号可读取资料但不可修改', async () => {
    const cookie = await loginAsAlice();
    db.update(users).set({ status: 'restricted' }).where(eq(users.username, 'alice')).run();

    const me = await app.inject({ method: 'GET', url: '/api/users/me', headers: { cookie } });
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie },
      payload: { nickname: '爱丽丝' },
    });

    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.status).toBe('restricted');
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.code).toBe('FORBIDDEN');
  });
});

describe('requireAdmin', () => {
  it('非管理员被拒绝，管理员放行', async () => {
    app.get('/api/_test/admin', { preHandler: [app.requireAdmin] }, async () => ({
      data: { ok: true },
    }));

    const code = seedInvite(db);
    const registered = await register({ username: 'alice', password: 'password1', invite_code: code });
    const cookie = sessionCookie(registered);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/_test/admin',
      headers: { cookie },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');

    db.update(users).set({ role: 'admin' }).where(eq(users.username, 'alice')).run();

    const allowed = await app.inject({
      method: 'GET',
      url: '/api/_test/admin',
      headers: { cookie },
    });
    expect(allowed.statusCode).toBe(200);
  });
});

describe('请求 ID 与统一错误', () => {
  it('透传客户端 X-Request-Id，缺省时服务端生成', async () => {
    const passthrough = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { 'x-request-id': 'req_client_1' },
    });
    const generated = await app.inject({ method: 'GET', url: '/api/health' });

    expect(passthrough.headers['x-request-id']).toBe('req_client_1');
    expect(String(generated.headers['x-request-id'])).toMatch(/^req_[0-9a-f]{16}$/);
  });

  it('未知路由返回统一 NOT_FOUND 结构', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/not-exists' });
    const body = response.json();

    expect(response.statusCode).toBe(404);
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.request_id).toBe(response.headers['x-request-id']);
  });

  it('非法 JSON 请求体不暴露内部信息', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{invalid',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('限流', () => {
  it('登录超过阈值返回 RATE_LIMITED', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({ RATE_LIMIT_LOGIN_MAX: '2', RATE_LIMIT_LOGIN_WINDOW_MS: '60000' }),
    });

    const first = await limited.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'password1' },
    });
    const second = await limited.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'password1' },
    });
    const third = await limited.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'password1' },
    });

    expect(first.statusCode).toBe(401);
    expect(second.statusCode).toBe(401);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('RATE_LIMITED');
    expect(third.json().error.request_id).toBe(third.headers['x-request-id']);

    await limited.close();
  });

  it('登录与注册阈值相互独立', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({
        RATE_LIMIT_LOGIN_MAX: '1',
        RATE_LIMIT_LOGIN_WINDOW_MS: '60000',
        RATE_LIMIT_REGISTER_MAX: '5',
        RATE_LIMIT_REGISTER_WINDOW_MS: '60000',
      }),
    });

    const code = seedInvite(db);
    const registered = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', password: 'password1', invite_code: code },
    });
    await limited.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'password1' },
    });
    const loginBlocked = await limited.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'password1' },
    });

    expect(registered.statusCode).toBe(201);
    expect(loginBlocked.statusCode).toBe(429);

    await limited.close();
  });

  it('注册超过阈值返回 RATE_LIMITED', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({ RATE_LIMIT_REGISTER_MAX: '1', RATE_LIMIT_REGISTER_WINDOW_MS: '60000' }),
    });

    const first = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', password: 'password1', invite_code: 'ABCD-EFGH-IJKL' },
    });
    const second = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'bob', password: 'password2', invite_code: 'ABCD-EFGH-IJKL' },
    });

    expect(first.statusCode).toBe(400);
    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe('RATE_LIMITED');

    await limited.close();
  });
});
