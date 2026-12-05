/**
 * 收件箱的状态标签与展示格式。
 * 标签只用令牌里的墨色、细线与强调色，不引入新的颜色体系。
 */
import type { AnswerStatus, InboxQuestion } from '../../api/inbox';
import type { QuestionStatus } from '../../api/questions';

export type TagTone = 'muted' | 'neutral' | 'accent' | 'danger' | 'success' | 'warning';

export interface StatusTag {
  label: string;
  tone: TagTone;
}

export const TAG_CLASSES: Record<TagTone, string> = {
  muted: 'border-line text-ink-faint',
  neutral: 'border-line-strong text-ink-muted',
  accent: 'border-accent text-accent',
  danger: 'border-danger text-danger',
  success: 'border-success text-success',
  warning: 'border-warning text-warning',
};

/** 生成状态：排队 → 生成中 → 已生成 / 生成失败 */
export function generationTag(status: QuestionStatus): StatusTag {
  switch (status) {
    case 'pending':
      return { label: '排队中', tone: 'neutral' };
    case 'generating':
      return { label: '生成中', tone: 'neutral' };
    case 'failed':
      return { label: '生成失败', tone: 'danger' };
    default:
      return { label: '已生成', tone: 'muted' };
  }
}

/** 审核状态：回答进入草稿之后才有意义；生成中与无回答返回 null */
export function reviewTag(status: AnswerStatus | null): StatusTag | null {
  switch (status) {
    case 'awaiting_review':
      return { label: '待审核', tone: 'accent' };
    case 'published':
      return { label: '已发布', tone: 'success' };
    case 'rejected':
      return { label: '已拒绝', tone: 'muted' };
    default:
      return null;
  }
}

/** 是否处于会被后台任务推进的中间态：需要轮询 */
export function isTransientStatus(status: QuestionStatus): boolean {
  return status === 'pending' || status === 'generating';
}

/** 提问者展示名：匿名问题只给「匿名提问」，不展示任何提问者字段 */
export function askerName(question: InboxQuestion): string {
  if (question.is_anonymous || question.asker === null) {
    return '匿名提问';
  }
  return question.asker.nickname.trim() || question.asker.username;
}

/** 提问者账号标识：匿名问题恒为 null */
export function askerHandle(question: InboxQuestion): string | null {
  if (question.is_anonymous || question.asker === null) {
    return null;
  }
  return question.asker.username;
}

function toDate(value: string | null): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value: string | null): string {
  const date = toDate(value);
  return date
    ? date.toLocaleString('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}

/** 列表里的短时间：月日 + 时分 */
export function formatShortTime(value: string | null): string {
  const date = toDate(value);
  return date
    ? date.toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}
