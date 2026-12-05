import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { type Answer, type AnswerStatus, answers, questions } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { type LogTx, writeOperationLog } from './logs.js';

/** 对外回答对象：字段与接口契约严格一致 */
export interface AnswerDto {
  id: string;
  question_id: string;
  owner_user_id: string;
  ai_content: string | null;
  final_content: string | null;
  status: AnswerStatus;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export function toAnswerDto(row: Answer): AnswerDto {
  return {
    id: row.id,
    question_id: row.questionId,
    owner_user_id: row.ownerUserId,
    ai_content: row.aiContent ?? null,
    final_content: row.finalContent ?? null,
    status: row.status,
    published_at: row.publishedAt ? row.publishedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function findAnswerByQuestionId(db: Database, questionId: string): Answer | undefined {
  return db.select().from(answers).where(eq(answers.questionId, questionId)).get();
}

/** 草稿态回答可被生成任务复用；已定稿（发布/拒绝/删除）的回答不参与重新生成 */
const DRAFT_STATUSES: AnswerStatus[] = ['generating', 'awaiting_review'];

/**
 * 确保问题有可写的回答行：不存在则新建（status = generating），
 * 已存在且处于草稿态则复用，已定稿则拒绝，避免覆盖已发布内容。
 */
export function ensureDraftAnswer(
  db: Database,
  input: { questionId: string; ownerUserId: string },
): Answer {
  const existing = findAnswerByQuestionId(db, input.questionId);
  if (existing) {
    if (DRAFT_STATUSES.includes(existing.status)) return existing;
    throw new AppError('CONFLICT', '回答已定稿，无法重新生成');
  }

  const now = new Date();
  db.insert(answers)
    .values({
      id: newId('ans'),
      questionId: input.questionId,
      ownerUserId: input.ownerUserId,
      status: 'generating',
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const created = findAnswerByQuestionId(db, input.questionId);
  if (!created) {
    throw new AppError('INTERNAL');
  }
  return created;
}

/** 生成成功：只写 ai_content 与状态，绝不触碰 final_content 与 published_at */
export function saveGeneratedAnswer(db: Database, answerId: string, content: string): Answer {
  const row = db
    .update(answers)
    .set({ aiContent: content, status: 'awaiting_review', updatedAt: new Date() })
    .where(eq(answers.id, answerId))
    .returning()
    .get();
  if (!row) {
    throw new AppError('NOT_FOUND', '回答不存在');
  }
  return row;
}

/** 生成失败：删除未完成且没有最终内容的回答行，避免留下永久中间态 */
export function removeEmptyDraftAnswers(db: Database, questionId: string): void {
  db.delete(answers)
    .where(
      and(
        eq(answers.questionId, questionId),
        inArray(answers.status, DRAFT_STATUSES),
        or(isNull(answers.finalContent), sql`trim(${answers.finalContent}) = ''`),
      ),
    )
    .run();
}

/* ───────────────────────── 箱主审核：发布 / 修改 / 拒绝 ───────────────────────── */

/** 事务内可用的查询句柄（`db.transaction` 回调参数） */
type ReviewTx = LogTx;

export type AnswerReviewAction =
  | 'answer.publish'
  | 'answer.edit_publish'
  | 'answer.edit_draft'
  | 'answer.reject';

export interface AnswerReviewInput {
  ownerUserId: string;
  questionId: string;
}

export interface EditAnswerInput extends AnswerReviewInput {
  content: string;
  publish: boolean;
}

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim().length === 0;
}

/**
 * 审核前置校验，顺序与接口契约一致：
 * 问题不存在 404 → 非箱主 403 → 问题已被删除 409 → 该问题尚无回答记录 404。
 */
function loadReviewTarget(tx: ReviewTx, input: AnswerReviewInput): Answer {
  const question = tx.select().from(questions).where(eq(questions.id, input.questionId)).get();
  if (!question) {
    throw new AppError('NOT_FOUND', '问题不存在');
  }
  if (question.ownerUserId !== input.ownerUserId) {
    throw new AppError('FORBIDDEN');
  }
  // 管理员删除问题后箱主不能再审核，避免问题被重新置为 published 而重新公开
  if (question.status === 'deleted') {
    throw new AppError('CONFLICT', '问题已被删除，无法审核');
  }

  const answer = tx.select().from(answers).where(eq(answers.questionId, question.id)).get();
  if (!answer) {
    throw new AppError('NOT_FOUND', '该问题还没有回答');
  }
  return answer;
}

/** 状态前置校验：仅 awaiting_review 可审核，published/rejected/deleted/generating 一律状态冲突 */
function assertReviewable(answer: Answer): void {
  if (answer.status !== 'awaiting_review') {
    throw new AppError('CONFLICT', '回答当前状态不允许该操作');
  }
}

/**
 * 条件更新：只有仍处于 awaiting_review 的回答才能被改写。
 * 受影响行数为 0 说明状态已被其他并发请求抢占，按状态冲突处理。
 */
function updateReviewableAnswer(
  tx: ReviewTx,
  answerId: string,
  patch: Partial<typeof answers.$inferInsert>,
): Answer {
  const updated = tx
    .update(answers)
    .set(patch)
    .where(and(eq(answers.id, answerId), eq(answers.status, 'awaiting_review')))
    .returning()
    .get();
  if (!updated) {
    throw new AppError('CONFLICT', '回答状态已变更，请刷新后重试');
  }
  return updated;
}

/** 关键业务操作留痕；detail 记录本次操作是否改动过回答内容 */
function logReviewAction(
  tx: ReviewTx,
  input: {
    operatorId: string;
    action: AnswerReviewAction;
    answerId: string;
    questionId: string;
    contentEdited: boolean;
  },
): void {
  writeOperationLog(tx, {
    operatorId: input.operatorId,
    action: input.action,
    targetType: 'answer',
    targetId: input.answerId,
    detail: { question_id: input.questionId, content_edited: input.contentEdited },
  });
}

/**
 * 直接发布：final_content 为空时回填 ai_content，回答与问题同事务置为 published。
 */
export function publishAnswer(db: Database, input: AnswerReviewInput): AnswerDto {
  return db.transaction((tx) => {
    const answer = loadReviewTarget(tx, input);
    assertReviewable(answer);

    const now = new Date();
    const updated = updateReviewableAnswer(tx, answer.id, {
      status: 'published',
      finalContent: isBlank(answer.finalContent) ? answer.aiContent : answer.finalContent,
      publishedAt: now,
      updatedAt: now,
    });

    tx.update(questions)
      .set({ status: 'published', updatedAt: now })
      .where(eq(questions.id, input.questionId))
      .run();

    logReviewAction(tx, {
      operatorId: input.ownerUserId,
      action: 'answer.publish',
      answerId: updated.id,
      questionId: input.questionId,
      contentEdited: false,
    });

    return toAnswerDto(updated);
  });
}

/**
 * 修改回答：只写 final_content，ai_content 永不覆盖（AI 原文与发布版本分离）。
 * publish 为 true 时同事务发布；为 false 时仅保存草稿，状态保持 awaiting_review。
 */
export function editAnswer(db: Database, input: EditAnswerInput): AnswerDto {
  return db.transaction((tx) => {
    const answer = loadReviewTarget(tx, input);
    assertReviewable(answer);

    const now = new Date();
    const patch: Partial<typeof answers.$inferInsert> = {
      finalContent: input.content,
      updatedAt: now,
    };
    if (input.publish) {
      patch.status = 'published';
      patch.publishedAt = now;
    }

    const updated = updateReviewableAnswer(tx, answer.id, patch);

    if (input.publish) {
      tx.update(questions)
        .set({ status: 'published', updatedAt: now })
        .where(eq(questions.id, input.questionId))
        .run();
    }

    logReviewAction(tx, {
      operatorId: input.ownerUserId,
      action: input.publish ? 'answer.edit_publish' : 'answer.edit_draft',
      answerId: updated.id,
      questionId: input.questionId,
      contentEdited: true,
    });

    return toAnswerDto(updated);
  });
}

/** 拒绝：回答与问题同事务置为 rejected，回答不会出现在任何公开接口 */
export function rejectAnswer(db: Database, input: AnswerReviewInput): AnswerDto {
  return db.transaction((tx) => {
    const answer = loadReviewTarget(tx, input);
    assertReviewable(answer);

    const now = new Date();
    const updated = updateReviewableAnswer(tx, answer.id, { status: 'rejected', updatedAt: now });

    tx.update(questions)
      .set({ status: 'rejected', updatedAt: now })
      .where(eq(questions.id, input.questionId))
      .run();

    logReviewAction(tx, {
      operatorId: input.ownerUserId,
      action: 'answer.reject',
      answerId: updated.id,
      questionId: input.questionId,
      contentEdited: false,
    });

    return toAnswerDto(updated);
  });
}
