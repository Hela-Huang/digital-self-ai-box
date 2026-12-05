import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { type InvitationCode, invitationCodes } from '../db/schema.js';
import { newId } from '../lib/ids.js';
import type { LogTx } from './logs.js';

/**
 * 邀请码：数据库只保存 SHA-256 哈希，明文仅在创建时返回一次。
 * 邀请码本身为高熵随机串，无需像密码一样使用慢哈希。
 */

// 去除 I/O/0/1 等易混淆字符；32 个字符对 256 取模无偏差
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const GROUPS = 3;
const GROUP_LENGTH = 4;

/** 归一化：忽略大小写、空格与分隔符，避免用户因输入格式被拒 */
export function normalizeInviteCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]/g, '');
}

export function hashInviteCode(code: string): string {
  return createHash('sha256').update(normalizeInviteCode(code)).digest('hex');
}

/** 生成形如 `ABCD-EFGH-IJKL` 的明文邀请码 */
export function generateInviteCode(): string {
  const bytes = randomBytes(GROUPS * GROUP_LENGTH);
  const groups: string[] = [];

  for (let group = 0; group < GROUPS; group += 1) {
    let chunk = '';
    for (let index = 0; index < GROUP_LENGTH; index += 1) {
      const byte = bytes[group * GROUP_LENGTH + index] as number;
      chunk += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
    groups.push(chunk);
  }

  return groups.join('-');
}

export interface CreateInvitationsOptions {
  count: number;
  expiresAt?: Date | null;
  createdBy?: string | null;
}

export interface CreatedInvitation {
  id: string;
  /** 明文邀请码，仅在创建时返回一次 */
  code: string;
  expiresAt: Date | null;
}

/** 在当前事务句柄内逐条创建邀请码，返回 ID 与明文（数据库内只落哈希） */
export function createInvitationRecords(tx: LogTx, options: CreateInvitationsOptions): CreatedInvitation[] {
  const created: CreatedInvitation[] = [];

  for (let index = 0; index < options.count; index += 1) {
    const code = generateInviteCode();
    const id = newId('inv');
    tx.insert(invitationCodes)
      .values({
        id,
        codeHash: hashInviteCode(code),
        expiresAt: options.expiresAt ?? null,
        createdBy: options.createdBy ?? null,
      })
      .run();
    created.push({ id, code, expiresAt: options.expiresAt ?? null });
  }

  return created;
}

/** 批量创建邀请码（单事务），返回明文列表（数据库内只落哈希） */
export function createInvitationCodes(db: Database, options: CreateInvitationsOptions): string[] {
  return db.transaction((tx) => createInvitationRecords(tx, options)).map((item) => item.code);
}

export function findInvitationByCode(db: Database, code: string): InvitationCode | undefined {
  return db
    .select()
    .from(invitationCodes)
    .where(eq(invitationCodes.codeHash, hashInviteCode(code)))
    .get();
}
