import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { invitationCodes, personas, users } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { hashInviteCode } from './invitations.js';
import { type PublicUser, findUserByUsername, toPublicUser } from './users.js';

export interface RegisterInput {
  username: string;
  password: string;
  inviteCode: string;
  nickname?: string;
}

function isUsernameUniqueViolation(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const { code, message } = cause as { code?: unknown; message?: unknown };
  return (
    typeof code === 'string' &&
    code.startsWith('SQLITE_CONSTRAINT') &&
    typeof message === 'string' &&
    message.includes('users.username')
  );
}

/**
 * 邀请码注册。用户创建、邀请码核销、persona 创建在同一个事务内完成，
 * 任一步失败整体回滚，不会留下脏数据。
 */
export async function registerWithInvite(db: Database, input: RegisterInput): Promise<PublicUser> {
  // 慢哈希放在事务外，避免拉长写锁持有时间
  const passwordHash = await hashPassword(input.password);
  const codeHash = hashInviteCode(input.inviteCode);
  const userId = newId('usr');
  const nickname = input.nickname ?? input.username;

  const created = db.transaction((tx) => {
    const invite = tx
      .select()
      .from(invitationCodes)
      .where(eq(invitationCodes.codeHash, codeHash))
      .get();
    if (!invite) {
      throw new AppError('INVITE_INVALID');
    }
    if (invite.status === 'used') {
      throw new AppError('INVITE_USED');
    }
    if (invite.status === 'disabled') {
      throw new AppError('INVITE_DISABLED');
    }
    if (invite.expiresAt !== null && invite.expiresAt.getTime() <= Date.now()) {
      throw new AppError('INVITE_EXPIRED');
    }

    if (tx.select().from(users).where(eq(users.username, input.username)).get()) {
      throw new AppError('USERNAME_TAKEN');
    }

    try {
      tx.insert(users)
        .values({ id: userId, username: input.username, passwordHash, nickname })
        .run();
    } catch (cause) {
      // 并发注册同名用户时由唯一索引兜底
      if (isUsernameUniqueViolation(cause)) {
        throw new AppError('USERNAME_TAKEN');
      }
      throw cause;
    }

    // 条件更新：只有仍为 available 的邀请码才能被核销，防止并发重复使用
    const claimed = tx
      .update(invitationCodes)
      .set({ status: 'used', usedBy: userId, usedAt: new Date() })
      .where(and(eq(invitationCodes.id, invite.id), eq(invitationCodes.status, 'available')))
      .run();
    if (claimed.changes === 0) {
      throw new AppError('INVITE_USED');
    }

    tx.insert(personas).values({ id: newId('per'), ownerUserId: userId }).run();

    const user = tx.select().from(users).where(eq(users.id, userId)).get();
    if (!user) {
      throw new AppError('INTERNAL');
    }
    return user;
  });

  return toPublicUser(created);
}

let dummyHash: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  // 账号不存在时也执行一次等量哈希，避免通过响应耗时区分账号是否存在
  dummyHash ??= hashPassword('ai-box-timing-equalizer-0');
  return dummyHash;
}

/** 账号不存在与密码错误返回同一个错误码与文案，不区分账号是否存在 */
export async function loginWithPassword(
  db: Database,
  username: string,
  password: string,
): Promise<PublicUser> {
  const user = findUserByUsername(db, username);

  if (!user) {
    await verifyPassword(password, await getDummyHash());
    throw new AppError('AUTH_INVALID_CREDENTIALS');
  }

  const matched = await verifyPassword(password, user.passwordHash);
  if (!matched) {
    throw new AppError('AUTH_INVALID_CREDENTIALS');
  }

  return toPublicUser(user);
}
