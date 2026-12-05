import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { type TempDatabase, createTempDatabase, testConfig } from './helpers.js';

let temp: TempDatabase;
let app: FastifyInstance | undefined;

beforeEach(() => {
  temp = createTempDatabase();
});

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
  temp.cleanup();
});

/** 登录限流阈值压到 1，便于用两次请求判定是否共用同一个桶 */
async function buildRateLimitedApp(trustProxy: 'true' | 'false'): Promise<FastifyInstance> {
  app = await buildApp({
    connection: temp.connection,
    logger: false,
    config: testConfig({
      TRUST_PROXY: trustProxy,
      RATE_LIMIT_LOGIN_MAX: '1',
      RATE_LIMIT_LOGIN_WINDOW_MS: '60000',
    }),
  });
  return app;
}

function login(target: FastifyInstance, forwardedFor: string) {
  return target.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-forwarded-for': forwardedFor },
    payload: { username: 'alice', password: 'password1' },
  });
}

describe('trustProxy 与限流分桶', () => {
  it('TRUST_PROXY=true 时按 X-Forwarded-For 分别计数', async () => {
    const trusted = await buildRateLimitedApp('true');

    const firstFromA = await login(trusted, '1.2.3.4');
    const firstFromB = await login(trusted, '5.6.7.8');
    const secondFromA = await login(trusted, '1.2.3.4');

    expect(firstFromA.statusCode).toBe(401);
    expect(firstFromB.statusCode).toBe(401);
    expect(secondFromA.statusCode).toBe(429);
    expect(secondFromA.json().error.code).toBe('RATE_LIMITED');
  });

  it('TRUST_PROXY=false 时忽略 X-Forwarded-For，所有请求共用一个桶', async () => {
    const direct = await buildRateLimitedApp('false');

    const firstFromA = await login(direct, '1.2.3.4');
    const firstFromB = await login(direct, '5.6.7.8');

    expect(firstFromA.statusCode).toBe(401);
    expect(firstFromB.statusCode).toBe(429);
    expect(firstFromB.json().error.code).toBe('RATE_LIMITED');
  });
});
