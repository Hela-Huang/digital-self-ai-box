import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { type AppConfig, buildConfig, parseEnv } from '../src/config.js';
import { type Database, type DatabaseConnection, createDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { type InvitationStatus, invitationCodes } from '../src/db/schema.js';
import { newId } from '../src/lib/ids.js';
import { generateInviteCode, hashInviteCode } from '../src/services/invitations.js';

export interface TempDatabase {
  connection: DatabaseConnection;
  file: string;
  cleanup(): void;
}

/** 每个用例使用独立的临时库文件，避免污染开发库 */
export function createTempDatabase(options: { migrate?: boolean } = {}): TempDatabase {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-box-test-'));
  const file = path.join(dir, 'test.db');

  if (options.migrate !== false) {
    runMigrations(file);
  }

  const connection = createDatabase(file);

  return {
    connection,
    file,
    cleanup() {
      connection.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** 用环境变量覆盖生成配置，便于验证限流等阈值可配置 */
export function testConfig(env: Record<string, string> = {}): AppConfig {
  return buildConfig(parseEnv({ ...process.env, ...env }));
}

/** 直接落库一条邀请码，返回明文；用于构造停用、过期等状态 */
export function seedInvite(
  db: Database,
  options: { status?: InvitationStatus; expiresAt?: Date | null } = {},
): string {
  const code = generateInviteCode();
  db.insert(invitationCodes)
    .values({
      id: newId('inv'),
      codeHash: hashInviteCode(code),
      status: options.status ?? 'available',
      expiresAt: options.expiresAt ?? null,
    })
    .run();
  return code;
}

/** 从响应头取出登录态 Cookie（name=value 形式） */
export function sessionCookie(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first).split(';')[0] as string;
}

export interface RegisteredUser {
  cookie: string;
  userId: string;
  username: string;
}

/** 走真实注册接口创建账号，返回登录态与用户 ID */
export async function registerUser(
  app: FastifyInstance,
  db: Database,
  username: string,
  password = 'password1',
): Promise<RegisteredUser> {
  const code = seedInvite(db);
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password, invite_code: code },
  });
  const body = response.json();
  if (response.statusCode !== 201) {
    throw new Error(`注册失败（${response.statusCode}）：${JSON.stringify(body)}`);
  }
  return { cookie: sessionCookie(response), userId: body.data.user.id, username };
}
