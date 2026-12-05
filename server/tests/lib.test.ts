import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkDatabase } from '../src/db/health.js';
import { AppError, ErrorCode, buildErrorBody, toAppError } from '../src/lib/errors.js';
import { newId, newRequestId } from '../src/lib/ids.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { signToken, verifyToken } from '../src/lib/token.js';
import { parseInput } from '../src/lib/validation.js';
import {
  createInvitationCodes,
  findInvitationByCode,
  generateInviteCode,
  hashInviteCode,
  normalizeInviteCode,
} from '../src/services/invitations.js';
import { createTempDatabase, type TempDatabase } from './helpers.js';

const SECRET = 'test-secret';

describe('lib/ids', () => {
  it('带业务前缀且不重复', () => {
    const first = newId('usr');
    const second = newId('usr_');

    expect(first).toMatch(/^usr_[0-9a-f]{16}$/);
    expect(second).toMatch(/^usr_[0-9a-f]{16}$/);
    expect(first).not.toBe(second);
    expect(newRequestId()).toMatch(/^req_[0-9a-f]{16}$/);
  });
});

describe('lib/password', () => {
  it('存储格式自描述且每次盐不同', async () => {
    const first = await hashPassword('password1');
    const second = await hashPassword('password1');

    expect(first.split('$')).toHaveLength(6);
    expect(first.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(first).not.toBe(second);
  });

  it('正确密码校验通过，错误密码与篡改哈希校验失败', async () => {
    const hash = await hashPassword('password1');

    await expect(verifyPassword('password1', hash)).resolves.toBe(true);
    await expect(verifyPassword('password2', hash)).resolves.toBe(false);

    const tampered = hash.slice(0, -2) + (hash.endsWith('AA') ? 'BB' : 'AA');
    await expect(verifyPassword('password1', tampered)).resolves.toBe(false);
  });

  it('非法存储格式返回 false 而不抛异常', async () => {
    await expect(verifyPassword('password1', 'not-a-hash')).resolves.toBe(false);
    await expect(verifyPassword('password1', 'scrypt$abc$8$1$c2FsdA==$aGFzaA==')).resolves.toBe(false);
  });
});

describe('lib/token', () => {
  const payload = { sub: 'usr_1', role: 'user', exp: Math.floor(Date.now() / 1000) + 60 };

  it('签发后可校验出原 payload', () => {
    const token = signToken(payload, SECRET);

    expect(token.split('.')).toHaveLength(2);
    expect(verifyToken(token, SECRET)).toEqual(payload);
  });

  it('密钥不符、签名被篡改、格式非法均返回 null', () => {
    const token = signToken(payload, SECRET);

    expect(verifyToken(token, 'other-secret')).toBeNull();
    expect(verifyToken(`${token}x`, SECRET)).toBeNull();
    expect(verifyToken('abc', SECRET)).toBeNull();
    expect(verifyToken('', SECRET)).toBeNull();

    const signature = token.split('.')[1] as string;
    const forged = Buffer.from(
      JSON.stringify({ sub: 'usr_2', role: 'admin', exp: payload.exp }),
      'utf8',
    ).toString('base64url');
    expect(verifyToken(`${forged}.${signature}`, SECRET)).toBeNull();
  });

  it('过期返回 null', () => {
    const expired = signToken({ sub: 'usr_1', role: 'user', exp: 1_700_000_000 }, SECRET);

    expect(verifyToken(expired, SECRET)).toBeNull();
    expect(verifyToken(expired, SECRET, 1_699_999_999_000)).toEqual({
      sub: 'usr_1',
      role: 'user',
      exp: 1_700_000_000,
    });
  });
});

describe('lib/errors', () => {
  it('错误码与默认状态码对应', () => {
    expect(new AppError('VALIDATION_ERROR').statusCode).toBe(400);
    expect(new AppError('INVITE_USED').statusCode).toBe(400);
    expect(new AppError('USERNAME_TAKEN').statusCode).toBe(409);
    expect(new AppError('AUTH_REQUIRED').statusCode).toBe(401);
    expect(new AppError('FORBIDDEN').statusCode).toBe(403);
    expect(new AppError('RATE_LIMITED').statusCode).toBe(429);
    expect(new AppError('NOT_FOUND').statusCode).toBe(404);
    expect(new AppError('INTERNAL').statusCode).toBe(500);
    expect(ErrorCode.INVITE_EXPIRED).toBe('INVITE_EXPIRED');
  });

  it('统一错误响应结构，details 仅在存在时出现', () => {
    const withoutDetails = buildErrorBody(new AppError('NOT_FOUND'), 'req_1');
    expect(withoutDetails).toEqual({
      error: { code: 'NOT_FOUND', message: '请求的资源不存在', request_id: 'req_1' },
    });

    const withDetails = buildErrorBody(
      new AppError('VALIDATION_ERROR', undefined, { details: { fields: { username: '不合法' } } }),
      'req_2',
    );
    expect(withDetails.error.details).toEqual({ fields: { username: '不合法' } });
  });

  it('未知异常收敛为 INTERNAL 且不泄露内部信息', () => {
    const leaky = Object.assign(new Error('SQLITE_ERROR: no such table users'), { statusCode: 500 });
    const appError = toAppError(leaky);

    expect(appError.code).toBe('INTERNAL');
    expect(appError.message).not.toContain('SQLITE');
    expect(toAppError(new Error('boom')).code).toBe('INTERNAL');
    expect(toAppError('boom').code).toBe('INTERNAL');
  });

  it('框架 4xx 异常按状态码映射', () => {
    expect(toAppError(Object.assign(new Error('x'), { statusCode: 404 })).code).toBe('NOT_FOUND');
    expect(toAppError(Object.assign(new Error('x'), { statusCode: 415 })).code).toBe('VALIDATION_ERROR');
    expect(toAppError(new AppError('INVITE_INVALID')).code).toBe('INVITE_INVALID');
  });

  it('parseInput 校验失败抛 VALIDATION_ERROR 并带字段级 details', () => {
    const schema = z.object({ username: z.string().min(3, '太短') });

    expect(parseInput(schema, { username: 'alice' })).toEqual({ username: 'alice' });

    try {
      parseInput(schema, { username: 'a' });
      expect.unreachable('应当抛出校验错误');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('VALIDATION_ERROR');
      expect(appError.details).toEqual({ fields: { username: '太短' } });
    }

    try {
      parseInput(z.object({ username: z.string() }), 'not-an-object');
      expect.unreachable('应当抛出校验错误');
    } catch (error) {
      expect((error as AppError).details).toEqual({ fields: { _root: expect.any(String) } });
    }
  });
});

describe('services/invitations', () => {
  const temps: TempDatabase[] = [];

  afterEach(() => {
    while (temps.length > 0) {
      temps.pop()?.cleanup();
    }
  });

  it('明文格式稳定且归一化后哈希一致', () => {
    const code = generateInviteCode();

    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalizeInviteCode(` ${code.toLowerCase().replace(/-/g, ' ')} `)).toBe(
      normalizeInviteCode(code),
    );
    expect(hashInviteCode(` ${code.toLowerCase()} `)).toBe(hashInviteCode(code));
    expect(hashInviteCode(code)).not.toBe(code);
  });

  it('批量创建只落哈希，明文可反查且状态为 available', () => {
    const temp = createTempDatabase();
    temps.push(temp);

    const codes = createInvitationCodes(temp.connection.db, {
      count: 3,
      expiresAt: new Date('2026-12-31T23:59:59.999Z'),
    });

    expect(codes).toHaveLength(3);
    expect(new Set(codes).size).toBe(3);

    for (const code of codes) {
      const row = findInvitationByCode(temp.connection.db, code);
      expect(row?.status).toBe('available');
      expect(row?.codeHash).toBe(hashInviteCode(code));
      expect(row?.codeHash).not.toContain(code.replace(/-/g, ''));
      expect(row?.expiresAt?.toISOString()).toBe('2026-12-31T23:59:59.999Z');
    }

    expect(findInvitationByCode(temp.connection.db, 'ABCD-EFGH-IJKL')).toBeUndefined();
  });
});

describe('db/health', () => {
  it('连接可用时返回 connected=true', () => {
    const temp = createTempDatabase();
    try {
      const health = checkDatabase(temp.connection.db);

      expect(health.connected).toBe(true);
      expect(health.error).toBeNull();
      expect(typeof health.latencyMs).toBe('number');
    } finally {
      temp.cleanup();
    }
  });

  it('连接关闭后返回 connected=false 与原因', () => {
    const temp = createTempDatabase();
    temp.connection.close();

    const health = checkDatabase(temp.connection.db);

    expect(health.connected).toBe(false);
    expect(typeof health.error).toBe('string');
    temp.cleanup();
  });
});
