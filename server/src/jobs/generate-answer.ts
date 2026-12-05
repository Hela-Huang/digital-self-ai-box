import { and, eq, inArray } from 'drizzle-orm';
import { type AiProvider, buildInboxQuestionRequest } from '../ai/provider.js';
import type { Database } from '../db/client.js';
import { type QuestionStatus, questions } from '../db/schema.js';
import { AppError, toAppError } from '../lib/errors.js';
import { newRequestId } from '../lib/ids.js';
import {
  ensureDraftAnswer,
  findAnswerByQuestionId,
  removeEmptyDraftAnswers,
  saveGeneratedAnswer,
} from '../services/answers.js';
import { buildOwnerContext, stripMockMarkers } from '../services/persona.js';

export interface GenerateAnswerDeps {
  db: Database;
  provider: AiProvider;
  /** 失败留痕；由调用方接到 Fastify 日志 */
  logError?(payload: Record<string, unknown>, message: string): void;
}

/**
 * 可被任务抢占的来源状态：新建与启动恢复为 pending，
 * failed / awaiting_review 只由箱主的重新生成接口入队。
 */
const CLAIMABLE_STATUSES: QuestionStatus[] = ['pending', 'failed', 'awaiting_review'];

/** 抢占前处于这些状态，说明本次是重新生成 / 重试，而非问题刚创建的首次生成 */
const RETRY_STATUSES: QuestionStatus[] = ['failed', 'awaiting_review'];

/**
 * A4 回答生成任务。
 * 1. 条件更新抢占状态，受影响行数为 0 直接退出（避免重复执行）；
 * 2. 确保回答行存在；
 * 3. 以箱主身份调用算法，提问者身份不提供给算法；
 * 4. 成功置 awaiting_review，失败置 failed 并清理无最终内容的中间态回答。
 * 生成流程永远不会把回答置为 published。
 */
export async function generateAnswer(deps: GenerateAnswerDeps, questionId: string): Promise<void> {
  const { db, provider } = deps;

  // 抢占会把状态改写成 generating，因此先读一次原状态来区分首次生成与重试
  const previous = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!previous) return;
  const isRetry =
    RETRY_STATUSES.includes(previous.status) || findAnswerByQuestionId(db, questionId) !== undefined;

  const claimed = db
    .update(questions)
    .set({ status: 'generating', updatedAt: new Date() })
    .where(and(eq(questions.id, questionId), inArray(questions.status, CLAIMABLE_STATUSES)))
    .run();
  if (claimed.changes === 0) return;

  const question = db.select().from(questions).where(eq(questions.id, questionId)).get();
  if (!question) return;

  try {
    // 重试必须走真实生成路径：剔除问题与上下文里的故障注入标记；
    // 首次生成保留标记，便于实测异常态。剔除后为空则不调用算法，按失败处理。
    const message = isRetry ? stripMockMarkers(question.content) : question.content;
    if (message.trim().length === 0) {
      throw new AppError('VALIDATION_ERROR', '问题内容为空');
    }
    const context = buildOwnerContext(db, question.ownerUserId).map((item) =>
      isRetry ? { ...item, content: stripMockMarkers(item.content) } : item,
    );

    const answer = ensureDraftAnswer(db, {
      questionId: question.id,
      ownerUserId: question.ownerUserId,
    });

    const response = await provider.generate(
      buildInboxQuestionRequest({
        requestId: newRequestId(),
        ownerUserId: question.ownerUserId,
        questionId: question.id,
        message,
        isAnonymous: question.isAnonymous,
        context,
      }),
    );

    saveGeneratedAnswer(db, answer.id, response.content);
    db.update(questions)
      .set({ status: 'awaiting_review', updatedAt: new Date() })
      .where(eq(questions.id, question.id))
      .run();
  } catch (error) {
    removeEmptyDraftAnswers(db, question.id);
    db.update(questions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(questions.id, question.id))
      .run();

    deps.logError?.(
      { err: error, question_id: question.id, error_code: toAppError(error).code },
      '提问箱回答生成失败',
    );
  }
}
