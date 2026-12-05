import { desc, eq, inArray, or, sql, type SQLWrapper } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import {
  type AnswerStatus,
  type InvitationStatus,
  type QuestionStatus,
  type UserRole,
  type UserStatus,
  answers,
  invitationCodes,
  operationLogs,
  questions,
  users,
} from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { createInvitationRecords } from './invitations.js';
import { writeOperationLog } from './logs.js';

/**
 * 运营管理后台的业务层。所有写操作都在事务内落库并写 operation_logs，
 * 鉴权由 routes 层的 requireAuth + requireAdmin 强制执行。
 */

/** 列表里的用户摘要（提问者 / 箱主 / 操作人 / 邀请码使用人） */
export interface AdminUserBrief {
  id: string;
  username: string;
  nickname: string;
}

export interface AdminUserItem extends AdminUserBrief {
  role: UserRole;
  status: UserStatus;
  created_at: string;
  question_count: number;
  answer_count: number;
}

export interface AdminQuestionItem {
  id: string;
  content: string;
  is_anonymous: boolean;
  status: QuestionStatus;
  owner: AdminUserBrief;
  /** 匿名问题恒为 null，与箱主端、公开接口保持一致的隐私口径 */
  asker: AdminUserBrief | null;
  created_at: string;
}

export interface AdminAnswerItem {
  id: string;
  question_id: string;
  question_content: string;
  owner: AdminUserBrief;
  status: AnswerStatus;
  ai_content: string | null;
  final_content: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminInvitationItem {
  id: string;
  status: InvitationStatus;
  expires_at: string | null;
  used_by: AdminUserBrief | null;
  used_at: string | null;
  created_by: AdminUserBrief | null;
  created_at: string;
}

export interface AdminLogItem {
  id: string;
  operator: AdminUserBrief | null;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: string | null;
  created_at: string;
}

export interface AdminCreatedInvitation {
  id: string;
  /** 明文邀请码，仅在创建响应中出现一次 */
  code: string;
  expires_at: string | null;
}

export interface AdminUsersPage {
  users: AdminUserItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface AdminQuestionsPage {
  questions: AdminQuestionItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface AdminAnswersPage {
  answers: AdminAnswerItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface AdminInvitationsPage {
  invitations: AdminInvitationItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface AdminLogsPage {
  logs: AdminLogItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface AdminListInput {
  page: number;
  pageSize: number;
  q?: string;
}

export interface AdminPageInput {
  page: number;
  pageSize: number;
}

function toIso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function toBrief(row: { id: string; username: string; nickname: string } | undefined): AdminUserBrief | null {
  return row ? { id: row.id, username: row.username, nickname: row.nickname } : null;
}

function normalizeKeyword(q: string | undefined): string | null {
  const value = (q ?? '').trim();
  return value.length > 0 ? value : null;
}

/** 转义 LIKE 通配符，避免搜索词里的 % 与 _ 被当作通配符 */
function likePattern(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function likeColumn(column: SQLWrapper, pattern: string) {
  return sql`${column} LIKE ${pattern} ESCAPE '\\'`;
}

/** 按 ID 批量取用户摘要，避免逐行查询 */
function loadUserBriefs(db: Database, ids: string[]): Map<string, AdminUserBrief> {
  const unique = [...new Set(ids)].filter((id) => id.length > 0);
  if (unique.length === 0) return new Map();

  const rows = db
    .select({ id: users.id, username: users.username, nickname: users.nickname })
    .from(users)
    .where(inArray(users.id, unique))
    .all();
  return new Map(rows.map((row) => [row.id, row]));
}

function requireBrief(map: Map<string, AdminUserBrief>, id: string): AdminUserBrief {
  const brief = map.get(id);
  if (!brief) {
    throw new AppError('INTERNAL');
  }
  return brief;
}

/* ───────────────────────── 用户管理 ───────────────────────── */

const ADMIN_USER_COLUMNS = {
  id: users.id,
  username: users.username,
  nickname: users.nickname,
  role: users.role,
  status: users.status,
  createdAt: users.createdAt,
  questionCount: sql<number>`(select count(*) from questions where questions.owner_user_id = users.id)`,
  answerCount: sql<number>`(select count(*) from answers where answers.owner_user_id = users.id)`,
};

type AdminUserRow = {
  id: string;
  username: string;
  nickname: string;
  role: UserRole;
  status: UserStatus;
  createdAt: Date;
  questionCount: number;
  answerCount: number;
};

function toAdminUserItem(row: AdminUserRow): AdminUserItem {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    role: row.role,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    question_count: Number(row.questionCount ?? 0),
    answer_count: Number(row.answerCount ?? 0),
  };
}

function requireAdminUser(db: Database, id: string): AdminUserItem {
  const row = db.select(ADMIN_USER_COLUMNS).from(users).where(eq(users.id, id)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '用户不存在');
  }
  return toAdminUserItem(row);
}

export function listAdminUsers(db: Database, input: AdminListInput): AdminUsersPage {
  const keyword = normalizeKeyword(input.q);
  const pattern = keyword ? likePattern(keyword) : null;
  const where = pattern
    ? or(likeColumn(users.username, pattern), likeColumn(users.nickname, pattern))
    : undefined;

  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(users)
    .where(where)
    .get();

  const rows = db
    .select(ADMIN_USER_COLUMNS)
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt), desc(sql`users.rowid`))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize)
    .all();

  return {
    users: rows.map(toAdminUserItem),
    page: input.page,
    page_size: input.pageSize,
    total: totalRow?.total ?? 0,
  };
}

export interface UpdateAdminUserStatusInput {
  adminUserId: string;
  targetUserId: string;
  status: UserStatus;
}

/** 限制 / 恢复账号；管理员不能修改自己的状态 */
export function updateAdminUserStatus(db: Database, input: UpdateAdminUserStatusInput): AdminUserItem {
  if (input.adminUserId === input.targetUserId) {
    throw new AppError('VALIDATION_ERROR', '不能修改自己的账号状态', {
      details: { fields: { status: '不能修改自己的账号状态' } },
    });
  }

  db.transaction((tx) => {
    const target = tx.select().from(users).where(eq(users.id, input.targetUserId)).get();
    if (!target) {
      throw new AppError('NOT_FOUND', '用户不存在');
    }

    tx.update(users).set({ status: input.status }).where(eq(users.id, target.id)).run();

    writeOperationLog(tx, {
      operatorId: input.adminUserId,
      action: input.status === 'restricted' ? 'user.restrict' : 'user.activate',
      targetType: 'user',
      targetId: target.id,
      detail: { previous_status: target.status },
    });
  });

  return requireAdminUser(db, input.targetUserId);
}

/* ───────────────────────── 问题管理 ───────────────────────── */

type QuestionRow = typeof questions.$inferSelect;

function toAdminQuestionItem(row: QuestionRow, briefs: Map<string, AdminUserBrief>): AdminQuestionItem {
  return {
    id: row.id,
    content: row.content,
    is_anonymous: row.isAnonymous,
    status: row.status,
    owner: requireBrief(briefs, row.ownerUserId),
    asker: row.isAnonymous ? null : toBrief(briefs.get(row.askerUserId)),
    created_at: row.createdAt.toISOString(),
  };
}

function requireAdminQuestion(db: Database, id: string): AdminQuestionItem {
  const row = db.select().from(questions).where(eq(questions.id, id)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '问题不存在');
  }
  return toAdminQuestionItem(row, loadUserBriefs(db, [row.ownerUserId, row.askerUserId]));
}

export function listAdminQuestions(db: Database, input: AdminListInput): AdminQuestionsPage {
  const keyword = normalizeKeyword(input.q);
  const pattern = keyword ? likePattern(keyword) : null;
  const where = pattern
    ? or(
        likeColumn(questions.content, pattern),
        sql`exists (select 1 from users where users.id = ${questions.ownerUserId} and (${likeColumn(
          users.username,
          pattern,
        )} or ${likeColumn(users.nickname, pattern)}))`,
      )
    : undefined;

  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(questions)
    .where(where)
    .get();

  const rows = db
    .select()
    .from(questions)
    .where(where)
    .orderBy(desc(questions.createdAt), desc(sql`questions.rowid`))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize)
    .all();

  const briefs = loadUserBriefs(
    db,
    rows.flatMap((row) => [row.ownerUserId, row.askerUserId]),
  );

  return {
    questions: rows.map((row) => toAdminQuestionItem(row, briefs)),
    page: input.page,
    page_size: input.pageSize,
    total: totalRow?.total ?? 0,
  };
}

export interface DeleteAdminQuestionInput {
  adminUserId: string;
  questionId: string;
}

/**
 * 软删除问题：只把 status 置为 deleted，不改回答内容，
 * 公开接口与箱主收件箱都会因此不再展示该问题。
 */
export function deleteAdminQuestion(db: Database, input: DeleteAdminQuestionInput): AdminQuestionItem {
  db.transaction((tx) => {
    const row = tx.select().from(questions).where(eq(questions.id, input.questionId)).get();
    if (!row) {
      throw new AppError('NOT_FOUND', '问题不存在');
    }
    if (row.status === 'deleted') {
      throw new AppError('CONFLICT', '问题已被删除');
    }

    tx.update(questions)
      .set({ status: 'deleted', updatedAt: new Date() })
      .where(eq(questions.id, row.id))
      .run();

    writeOperationLog(tx, {
      operatorId: input.adminUserId,
      action: 'question.delete',
      targetType: 'question',
      targetId: row.id,
      detail: { previous_status: row.status },
    });
  });

  return requireAdminQuestion(db, input.questionId);
}

/* ───────────────────────── 回答管理 ───────────────────────── */

interface AdminAnswerRow {
  id: string;
  questionId: string;
  questionContent: string;
  ownerUserId: string;
  status: AnswerStatus;
  aiContent: string | null;
  finalContent: string | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const ADMIN_ANSWER_COLUMNS = {
  id: answers.id,
  questionId: answers.questionId,
  questionContent: questions.content,
  ownerUserId: answers.ownerUserId,
  status: answers.status,
  aiContent: answers.aiContent,
  finalContent: answers.finalContent,
  publishedAt: answers.publishedAt,
  createdAt: answers.createdAt,
  updatedAt: answers.updatedAt,
};

function toAdminAnswerItem(row: AdminAnswerRow, briefs: Map<string, AdminUserBrief>): AdminAnswerItem {
  return {
    id: row.id,
    question_id: row.questionId,
    question_content: row.questionContent,
    owner: requireBrief(briefs, row.ownerUserId),
    status: row.status,
    ai_content: row.aiContent ?? null,
    final_content: row.finalContent ?? null,
    published_at: toIso(row.publishedAt),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function requireAdminAnswer(db: Database, id: string): AdminAnswerItem {
  const row = db
    .select(ADMIN_ANSWER_COLUMNS)
    .from(answers)
    .innerJoin(questions, eq(answers.questionId, questions.id))
    .where(eq(answers.id, id))
    .get();
  if (!row) {
    throw new AppError('NOT_FOUND', '回答不存在');
  }
  return toAdminAnswerItem(row, loadUserBriefs(db, [row.ownerUserId]));
}

export function listAdminAnswers(db: Database, input: AdminListInput): AdminAnswersPage {
  const keyword = normalizeKeyword(input.q);
  const pattern = keyword ? likePattern(keyword) : null;
  const where = pattern
    ? or(
        likeColumn(questions.content, pattern),
        likeColumn(answers.aiContent, pattern),
        likeColumn(answers.finalContent, pattern),
        sql`exists (select 1 from users where users.id = ${answers.ownerUserId} and (${likeColumn(
          users.username,
          pattern,
        )} or ${likeColumn(users.nickname, pattern)}))`,
      )
    : undefined;

  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(answers)
    .innerJoin(questions, eq(answers.questionId, questions.id))
    .where(where)
    .get();

  const rows = db
    .select(ADMIN_ANSWER_COLUMNS)
    .from(answers)
    .innerJoin(questions, eq(answers.questionId, questions.id))
    .where(where)
    .orderBy(desc(answers.createdAt), desc(sql`answers.rowid`))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize)
    .all();

  const briefs = loadUserBriefs(
    db,
    rows.map((row) => row.ownerUserId),
  );

  return {
    answers: rows.map((row) => toAdminAnswerItem(row, briefs)),
    page: input.page,
    page_size: input.pageSize,
    total: totalRow?.total ?? 0,
  };
}

export interface DeleteAdminAnswerInput {
  adminUserId: string;
  answerId: string;
}

/**
 * 软删除回答：只把 status 置为 deleted，绝不修改 ai_content / final_content，
 * 也不改动箱主的审核流程数据；删除后公开接口不再展示且箱主无法再审核。
 */
export function deleteAdminAnswer(db: Database, input: DeleteAdminAnswerInput): AdminAnswerItem {
  db.transaction((tx) => {
    const row = tx.select().from(answers).where(eq(answers.id, input.answerId)).get();
    if (!row) {
      throw new AppError('NOT_FOUND', '回答不存在');
    }
    if (row.status === 'deleted') {
      throw new AppError('CONFLICT', '回答已被删除');
    }

    tx.update(answers)
      .set({ status: 'deleted', updatedAt: new Date() })
      .where(eq(answers.id, row.id))
      .run();

    writeOperationLog(tx, {
      operatorId: input.adminUserId,
      action: 'answer.delete',
      targetType: 'answer',
      targetId: row.id,
      detail: { previous_status: row.status },
    });
  });

  return requireAdminAnswer(db, input.answerId);
}

/* ───────────────────────── 邀请码管理 ───────────────────────── */

type InvitationRow = typeof invitationCodes.$inferSelect;

function toAdminInvitationItem(row: InvitationRow, briefs: Map<string, AdminUserBrief>): AdminInvitationItem {
  return {
    id: row.id,
    status: row.status,
    expires_at: toIso(row.expiresAt),
    used_by: row.usedBy ? toBrief(briefs.get(row.usedBy)) : null,
    used_at: toIso(row.usedAt),
    created_by: row.createdBy ? toBrief(briefs.get(row.createdBy)) : null,
    created_at: row.createdAt.toISOString(),
  };
}

/** 列表只返回哈希以外的元信息，接口层与数据库层都不存在明文邀请码 */
export function listAdminInvitations(db: Database, input: AdminPageInput): AdminInvitationsPage {
  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(invitationCodes)
    .get();

  const rows = db
    .select()
    .from(invitationCodes)
    .orderBy(desc(invitationCodes.createdAt), desc(sql`invitation_codes.rowid`))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize)
    .all();

  const briefs = loadUserBriefs(
    db,
    rows.flatMap((row) => [row.usedBy, row.createdBy].filter((id): id is string => id !== null)),
  );

  return {
    invitations: rows.map((row) => toAdminInvitationItem(row, briefs)),
    page: input.page,
    page_size: input.pageSize,
    total: totalRow?.total ?? 0,
  };
}

function requireAdminInvitation(db: Database, id: string): AdminInvitationItem {
  const row = db.select().from(invitationCodes).where(eq(invitationCodes.id, id)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '邀请码不存在');
  }
  return toAdminInvitationItem(
    row,
    loadUserBriefs(db, [row.usedBy, row.createdBy].filter((id): id is string => id !== null)),
  );
}

export interface CreateAdminInvitationsInput {
  adminUserId: string;
  count: number;
  expiresAt: Date | null;
}

/** 批量创建邀请码：明文只在本次响应里返回，数据库仅存哈希 */
export function createAdminInvitations(
  db: Database,
  input: CreateAdminInvitationsInput,
): AdminCreatedInvitation[] {
  const created = db.transaction((tx) => {
    const records = createInvitationRecords(tx, {
      count: input.count,
      expiresAt: input.expiresAt,
      createdBy: input.adminUserId,
    });

    writeOperationLog(tx, {
      operatorId: input.adminUserId,
      action: 'invitation.create',
      targetType: 'invitation',
      targetId: null,
      detail: { count: input.count },
    });

    return records;
  });

  return created.map((record) => ({
    id: record.id,
    code: record.code,
    expires_at: toIso(record.expiresAt),
  }));
}

export interface UpdateAdminInvitationInput {
  adminUserId: string;
  invitationId: string;
  status: 'available' | 'disabled';
}

/** 停用 / 恢复未使用的邀请码；已使用的邀请码返回状态冲突 */
export function updateAdminInvitationStatus(
  db: Database,
  input: UpdateAdminInvitationInput,
): AdminInvitationItem {
  db.transaction((tx) => {
    const row = tx.select().from(invitationCodes).where(eq(invitationCodes.id, input.invitationId)).get();
    if (!row) {
      throw new AppError('NOT_FOUND', '邀请码不存在');
    }
    if (row.status === 'used') {
      throw new AppError('CONFLICT', '邀请码已被使用，无法停用或恢复');
    }

    tx.update(invitationCodes)
      .set({ status: input.status })
      .where(eq(invitationCodes.id, row.id))
      .run();

    writeOperationLog(tx, {
      operatorId: input.adminUserId,
      action: input.status === 'disabled' ? 'invitation.disable' : 'invitation.enable',
      targetType: 'invitation',
      targetId: row.id,
      detail: { previous_status: row.status },
    });
  });

  return requireAdminInvitation(db, input.invitationId);
}

/* ───────────────────────── 操作日志 ───────────────────────── */

export function listAdminLogs(db: Database, input: AdminPageInput): AdminLogsPage {
  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(operationLogs)
    .get();

  const rows = db
    .select()
    .from(operationLogs)
    .orderBy(desc(operationLogs.createdAt), desc(sql`operation_logs.rowid`))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize)
    .all();

  const briefs = loadUserBriefs(
    db,
    rows.map((row) => row.operatorId).filter((id): id is string => id !== null),
  );

  return {
    logs: rows.map((row) => ({
      id: row.id,
      operator: row.operatorId ? toBrief(briefs.get(row.operatorId)) : null,
      action: row.action,
      target_type: row.targetType,
      target_id: row.targetId ?? null,
      detail: row.detail ?? null,
      created_at: row.createdAt.toISOString(),
    })),
    page: input.page,
    page_size: input.pageSize,
    total: totalRow?.total ?? 0,
  };
}

/* ───────────────────────── 管理员引导 ───────────────────────── */

export interface GrantAdminResult {
  user: AdminUserBrief & { role: UserRole };
  /** false 表示该账号已经是管理员，本次为幂等空操作 */
  changed: boolean;
}

/**
 * 把指定用户提升为管理员（幂等）：重复执行不报错、不改状态，
 * 每次执行都留一条 admin.grant 日志，操作人记为被提升者自身。
 */
export function grantAdminRole(db: Database, username: string): GrantAdminResult {
  const normalized = username.trim();
  if (normalized.length === 0) {
    throw new AppError('VALIDATION_ERROR', '用户名不能为空');
  }

  return db.transaction((tx) => {
    const row = tx.select().from(users).where(eq(users.username, normalized)).get();
    if (!row) {
      throw new AppError('NOT_FOUND', `用户不存在：${normalized}`);
    }

    const changed = row.role !== 'admin';
    if (changed) {
      tx.update(users).set({ role: 'admin' }).where(eq(users.id, row.id)).run();
    }

    writeOperationLog(tx, {
      operatorId: row.id,
      action: 'admin.grant',
      targetType: 'user',
      targetId: row.id,
      detail: { previous_role: row.role, changed },
    });

    return {
      user: { id: row.id, username: row.username, nickname: row.nickname, role: 'admin' as UserRole },
      changed,
    };
  });
}
