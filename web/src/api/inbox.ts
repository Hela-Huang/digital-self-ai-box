/**
 * 提问箱（箱主视角）接口：收件箱、问题详情与回答审核。
 * 匿名问题后端恒不返回 `asker`，前端也不得推测或补全提问者身份。
 */
import { apiRequest } from './client';
import type { QuestionStatus } from './questions';

export interface InboxSummary {
  awaiting_review: number;
}

export type AnswerStatus =
  | 'generating'
  | 'awaiting_review'
  | 'published'
  | 'rejected'
  | 'deleted';

export interface AskerBrief {
  username: string;
  nickname: string;
  avatar: string | null;
}

export interface InboxQuestion {
  id: string;
  content: string;
  is_anonymous: boolean;
  /** 匿名问题恒为 null */
  asker: AskerBrief | null;
  status: QuestionStatus;
  answer: { id: string; status: AnswerStatus } | null;
  created_at: string;
}

export interface InboxList {
  questions: InboxQuestion[];
  awaiting_review: number;
}

export interface Answer {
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

export interface QuestionDetail {
  question: InboxQuestion;
  answer: Answer | null;
}

/** 与后端 `answerContentSchema` 一致：首尾空白不计，长度 1-2000 */
export const ANSWER_CONTENT_MAX_LENGTH = 2000;

export interface EditAnswerInput {
  questionId: string;
  content: string;
  /** false 表示只保存草稿，回答仍处于待审核状态 */
  publish: boolean;
}

/** 待审核数量：布局里的审核入口据此展示徽标 */
export async function fetchInboxSummary(): Promise<InboxSummary> {
  return apiRequest<InboxSummary>('/questions/inbox/summary');
}

/** 收件箱：按提问时间倒序，已删除问题不返回 */
export async function fetchInbox(): Promise<InboxList> {
  return apiRequest<InboxList>('/questions/inbox');
}

export async function fetchQuestionDetail(questionId: string): Promise<QuestionDetail> {
  return apiRequest<QuestionDetail>(`/questions/${encodeURIComponent(questionId)}`);
}

/** 直接发布：仅 `awaiting_review` 的回答可发布 */
export async function publishAnswer(questionId: string): Promise<Answer> {
  const { answer } = await apiRequest<{ answer: Answer }>(
    `/questions/${encodeURIComponent(questionId)}/answer/publish`,
    { method: 'POST', body: {} },
  );
  return answer;
}

/** 修改后发布 / 只保存草稿：`ai_content` 永不覆盖 */
export async function editAnswer(input: EditAnswerInput): Promise<Answer> {
  const { answer } = await apiRequest<{ answer: Answer }>(
    `/questions/${encodeURIComponent(input.questionId)}/answer`,
    {
      method: 'PATCH',
      body: { content: input.content, publish: input.publish },
    },
  );
  return answer;
}

/** 拒绝回答：之后不可再发布，也不会出现在公开主页 */
export async function rejectAnswer(questionId: string): Promise<Answer> {
  const { answer } = await apiRequest<{ answer: Answer }>(
    `/questions/${encodeURIComponent(questionId)}/answer/reject`,
    { method: 'POST', body: {} },
  );
  return answer;
}

/** 重新生成 / 失败重试：异步任务，返回入队前的问题快照，需轮询状态 */
export async function regenerateAnswer(questionId: string): Promise<InboxQuestion> {
  const { question } = await apiRequest<{ question: InboxQuestion }>(
    `/questions/${encodeURIComponent(questionId)}/answer/regenerate`,
    { method: 'POST', body: {} },
  );
  return question;
}
