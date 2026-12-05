import { and, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import {
  type Answer,
  type AnswerStatus,
  type Question,
  type QuestionStatus,
  type User,
  answers,
  questions,
  users,
} from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { type AnswerDto, findAnswerByQuestionId, toAnswerDto } from './answers.js';
import { findUserById, findUserByUsername } from './users.js';

/** 提问者视角的问题对象（提交接口返回） */
export interface AskerQuestionDto {
  id: string;
  owner_username: string;
  content: string;
  is_anonymous: boolean;
  status: QuestionStatus;
  created_at: string;
}

/** 箱主视角的提问者摘要；匿名问题恒为 null */
export interface AskerBrief {
  username: string;
  nickname: string;
  avatar: string | null;
}

/** 箱主视角的问题对象（收件箱与详情） */
export interface OwnerQuestionDto {
  id: string;
  content: string;
  is_anonymous: boolean;
  asker: AskerBrief | null;
  status: QuestionStatus;
  answer: { id: string; status: AnswerStatus } | null;
  created_at: string;
}

/** 未提供 Idempotency-Key 时的兜底去重窗口 */
export const QUESTION_DEDUP_WINDOW_MS = 60_000;

/** 当前用户待审核回答数量，用于审核入口的未读提示；与收件箱一致排除已删除问题 */
export function countAwaitingReview(db: Database, ownerUserId: string): number {
  const row = db
    .select({ total: sql<number>`count(*)` })
    .from(questions)
    .where(
      and(
        eq(questions.ownerUserId, ownerUserId),
        eq(questions.status, 'awaiting_review'),
        ne(questions.status, 'deleted'),
      ),
    )
    .get();

  return row?.total ?? 0;
}

function toAskerBrief(user: User): AskerBrief {
  return { username: user.username, nickname: user.nickname, avatar: user.avatar ?? null };
}

function toAskerQuestionDto(db: Database, row: Question): AskerQuestionDto {
  const owner = findUserById(db, row.ownerUserId);
  if (!owner) {
    throw new AppError('INTERNAL');
  }
  return {
    id: row.id,
    owner_username: owner.username,
    content: row.content,
    is_anonymous: row.isAnonymous,
    status: row.status,
    created_at: row.createdAt.toISOString(),
  };
}

function toOwnerQuestionDto(
  row: Question,
  asker: User | undefined,
  answer: Answer | undefined,
  exposeAsker: boolean,
): OwnerQuestionDto {
  return {
    id: row.id,
    content: row.content,
    is_anonymous: row.isAnonymous,
    asker: exposeAsker && asker ? toAskerBrief(asker) : null,
    status: row.status,
    answer: answer ? { id: answer.id, status: answer.status } : null,
    created_at: row.createdAt.toISOString(),
  };
}

/** 单条问题的箱主视角视图：exposeAsker 决定是否暴露提问者身份 */
export function loadOwnerQuestion(db: Database, row: Question, exposeAsker: boolean): OwnerQuestionDto {
  return toOwnerQuestionDto(
    row,
    findUserById(db, row.askerUserId),
    findAnswerByQuestionId(db, row.id),
    exposeAsker,
  );
}

function isIdempotencyUniqueViolation(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const { code, message } = cause as { code?: unknown; message?: unknown };
  return (
    typeof code === 'string' &&
    code.startsWith('SQLITE_CONSTRAINT') &&
    typeof message === 'string' &&
    message.includes('questions.idempotency_key')
  );
}

export interface CreateQuestionInput {
  askerUserId: string;
  ownerUsername: string;
  content: string;
  isAnonymous: boolean;
  /** 原始 Idempotency-Key，落库前按提问者作用域隔离 */
  idempotencyKey?: string;
}

export interface CreateQuestionResult {
  question: AskerQuestionDto;
  /** false 表示命中幂等或兜底去重，返回已存在的问题 */
  created: boolean;
}

/**
 * 创建问题。幂等键按 `{asker_user_id}:{key}` 落库（表上是全局唯一索引），
 * 因此不同提问者使用同一个 key 互不影响；未提供 key 时按
 * 「同一提问者 + 同一目标 + 相同内容 + 60 秒内」兜底去重。
 */
export function createQuestion(db: Database, input: CreateQuestionInput): CreateQuestionResult {
  const owner = findUserByUsername(db, input.ownerUsername);
  if (!owner) {
    throw new AppError('NOT_FOUND', '目标用户不存在');
  }

  const scopedKey =
    input.idempotencyKey === undefined ? null : `${input.askerUserId}:${input.idempotencyKey}`;

  if (scopedKey !== null) {
    const existing = db.select().from(questions).where(eq(questions.idempotencyKey, scopedKey)).get();
    if (existing) {
      return { question: toAskerQuestionDto(db, existing), created: false };
    }
  } else {
    const threshold = new Date(Date.now() - QUESTION_DEDUP_WINDOW_MS);
    const existing = db
      .select()
      .from(questions)
      .where(
        and(
          eq(questions.askerUserId, input.askerUserId),
          eq(questions.ownerUserId, owner.id),
          eq(questions.content, input.content),
          gte(questions.createdAt, threshold),
        ),
      )
      .orderBy(desc(questions.createdAt), desc(sql`rowid`))
      .get();
    if (existing) {
      return { question: toAskerQuestionDto(db, existing), created: false };
    }
  }

  const id = newId('qst');
  const now = new Date();
  try {
    db.insert(questions)
      .values({
        id,
        ownerUserId: owner.id,
        askerUserId: input.askerUserId,
        content: input.content,
        isAnonymous: input.isAnonymous,
        status: 'pending',
        idempotencyKey: scopedKey,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  } catch (cause) {
    // 并发提交同一幂等键时由唯一索引兜底
    if (scopedKey !== null && isIdempotencyUniqueViolation(cause)) {
      const existing = db.select().from(questions).where(eq(questions.idempotencyKey, scopedKey)).get();
      if (existing) {
        return { question: toAskerQuestionDto(db, existing), created: false };
      }
    }
    throw cause;
  }

  const row = db.select().from(questions).where(eq(questions.id, id)).get();
  if (!row) {
    throw new AppError('INTERNAL');
  }
  return { question: toAskerQuestionDto(db, row), created: true };
}

export interface InboxResult {
  questions: OwnerQuestionDto[];
  awaiting_review: number;
}

/** 收件箱：只返回本人收到且未删除的问题，按创建时间倒序；匿名问题不暴露提问者 */
export function listInbox(db: Database, ownerUserId: string): InboxResult {
  const rows = db
    .select()
    .from(questions)
    .where(and(eq(questions.ownerUserId, ownerUserId), ne(questions.status, 'deleted')))
    .orderBy(desc(questions.createdAt), desc(sql`rowid`))
    .all();

  const askerIds = [...new Set(rows.map((row) => row.askerUserId))];
  const askers = askerIds.length > 0 ? db.select().from(users).where(inArray(users.id, askerIds)).all() : [];
  const askerMap = new Map(askers.map((user) => [user.id, user]));

  const questionIds = rows.map((row) => row.id);
  const answerRows =
    questionIds.length > 0
      ? db.select().from(answers).where(inArray(answers.questionId, questionIds)).all()
      : [];
  const answerMap = new Map(answerRows.map((answer) => [answer.questionId, answer]));

  return {
    questions: rows.map((row) =>
      toOwnerQuestionDto(row, askerMap.get(row.askerUserId), answerMap.get(row.id), !row.isAnonymous),
    ),
    awaiting_review: countAwaitingReview(db, ownerUserId),
  };
}

export interface QuestionDetail {
  question: OwnerQuestionDto;
  answer: AnswerDto | null;
}

/**
 * 问题详情：仅箱主与提问者可见。
 * 箱主视角下匿名问题 asker 恒为 null；提问者本人查看时返回其自身信息。
 */
export function getQuestionDetail(db: Database, viewerUserId: string, questionId: string): QuestionDetail {
  const row = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '问题不存在');
  }

  const isOwner = row.ownerUserId === viewerUserId;
  if (!isOwner && row.askerUserId !== viewerUserId) {
    throw new AppError('FORBIDDEN');
  }

  const answer = findAnswerByQuestionId(db, row.id);
  return {
    question: loadOwnerQuestion(db, row, isOwner ? !row.isAnonymous : true),
    answer: answer ? toAnswerDto(answer) : null,
  };
}

/** 回答详情：仅箱主可访问，问题不存在或尚无回答记录均返回 404 */
export function getOwnerAnswer(db: Database, ownerUserId: string, questionId: string): AnswerDto {
  const row = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '问题不存在');
  }
  if (row.ownerUserId !== ownerUserId) {
    throw new AppError('FORBIDDEN');
  }

  const answer = findAnswerByQuestionId(db, row.id);
  if (!answer) {
    throw new AppError('NOT_FOUND', '该问题还没有回答');
  }
  return toAnswerDto(answer);
}

/** 允许重新生成的问题状态；已发布/已拒绝/已删除一律状态冲突 */
const REGENERABLE_STATUSES: QuestionStatus[] = ['failed', 'awaiting_review'];

/** 重新生成前置校验：仅箱主，且问题处于可重新生成状态 */
export function requireRegenerableQuestion(db: Database, ownerUserId: string, questionId: string): Question {
  const row = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '问题不存在');
  }
  if (row.ownerUserId !== ownerUserId) {
    throw new AppError('FORBIDDEN');
  }
  if (!REGENERABLE_STATUSES.includes(row.status)) {
    throw new AppError('CONFLICT', '当前状态不允许重新生成');
  }
  return row;
}
