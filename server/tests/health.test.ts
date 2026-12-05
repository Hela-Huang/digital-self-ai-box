import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createTempDatabase, type TempDatabase } from './helpers.js';

const temps: TempDatabase[] = [];

function tempDatabase(): TempDatabase {
  const temp = createTempDatabase();
  temps.push(temp);
  return temp;
}

afterEach(() => {
  while (temps.length > 0) {
    temps.pop()?.cleanup();
  }
});

describe('GET /api/health', () => {
  it('返回服务状态与数据库连通性', async () => {
    const temp = tempDatabase();
    const app = await buildApp({ connection: temp.connection, logger: false });

    const response = await app.inject({ method: 'GET', url: '/api/health' });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.data.status).toBe('ok');
    expect(body.data.database.connected).toBe(true);
    expect(body.data.database.error).toBeNull();
    expect(typeof body.data.uptime_s).toBe('number');

    await app.close();
  });

  it('数据库不可用时返回 503', async () => {
    const temp = tempDatabase();
    temp.connection.close();
    const app = await buildApp({ connection: temp.connection, logger: false });

    const response = await app.inject({ method: 'GET', url: '/api/health' });
    const body = response.json();

    expect(response.statusCode).toBe(503);
    expect(body.data.status).toBe('error');
    expect(body.data.database.connected).toBe(false);

    await app.close();
  });
});
