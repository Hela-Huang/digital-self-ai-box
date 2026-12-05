/**
 * 提问提交接口（需登录）。
 * 同一份草稿重复提交时沿用同一个 `Idempotency-Key`，由后端保证不重复创建问题。
 */
import { apiRequest } from './client';

/** 与后端 `questionContentSchema` 一致：首尾空白不计，长度 1-500 */
export const QUESTION_CONTENT_MAX_LENGTH = 500;

export type QuestionStatus =
  | 'pending'
  | 'generating'
  | 'awaiting_review'
  | 'published'
  | 'rejected'
  | 'failed'
  | 'deleted';

export interface CreatedQuestion {
  id: string;
  owner_username: string;
  content: string;
  is_anonymous: boolean;
  status: QuestionStatus;
  created_at: string;
}

export interface CreateQuestionInput {
  ownerUsername: string;
  content: string;
  isAnonymous: boolean;
  idempotencyKey: string;
}

export async function createQuestion(input: CreateQuestionInput): Promise<CreatedQuestion> {
  const { question } = await apiRequest<{ question: CreatedQuestion }>('/questions', {
    method: 'POST',
    body: {
      owner_username: input.ownerUsername,
      content: input.content,
      is_anonymous: input.isAnonymous,
    },
    headers: { 'Idempotency-Key': input.idempotencyKey },
  });
  return question;
}
