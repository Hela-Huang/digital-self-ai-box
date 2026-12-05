import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { type User, users } from '../db/schema.js';

/** 对外暴露的用户字段，严格与接口契约一致；password_hash 等内部字段不外泄 */
export interface PublicUser {
  id: string;
  username: string;
  nickname: string;
  avatar: string | null;
  bio: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'restricted';
  created_at: string;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    avatar: user.avatar ?? null,
    bio: user.bio ?? null,
    role: user.role,
    status: user.status,
    created_at: user.createdAt.toISOString(),
  };
}

export function findUserById(db: Database, id: string): User | undefined {
  return db.select().from(users).where(eq(users.id, id)).get();
}

export function findUserByUsername(db: Database, username: string): User | undefined {
  return db.select().from(users).where(eq(users.username, username)).get();
}

export interface ProfilePatch {
  nickname?: string;
  avatar?: string | null;
  bio?: string | null;
}

/** 只更新显式传入的字段；空对象为幂等空操作 */
export function updateUserProfile(db: Database, id: string, patch: ProfilePatch): User | undefined {
  const changes: Partial<typeof users.$inferInsert> = {};
  if (patch.nickname !== undefined) changes.nickname = patch.nickname;
  if (patch.avatar !== undefined) changes.avatar = patch.avatar;
  if (patch.bio !== undefined) changes.bio = patch.bio;

  if (Object.keys(changes).length === 0) {
    return findUserById(db, id);
  }

  return db.update(users).set(changes).where(eq(users.id, id)).returning().get();
}
