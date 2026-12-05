import { isApiError } from '../../api/client';
import type { FormAlertTone } from '../../design';

export interface InboxNotice {
  tone: FormAlertTone;
  title: string;
  message?: string;
  /** 状态冲突：提示刷新并由界面提供刷新入口 */
  conflict?: boolean;
}

/** 审核操作失败的归类提示；后端 message 优先展示 */
export function describeReviewError(error: unknown, fallbackTitle: string): InboxNotice {
  if (!isApiError(error)) {
    return { tone: 'error', title: fallbackTitle, message: '请稍后重试。' };
  }

  switch (error.code) {
    case 'CONFLICT':
      return {
        tone: 'warning',
        title: '该回答状态已变化，请刷新',
        message: error.message,
        conflict: true,
      };
    case 'FORBIDDEN':
      return { tone: 'warning', title: '无权限执行该操作', message: error.message };
    case 'AUTH_REQUIRED':
      return { tone: 'warning', title: '登录已失效', message: '请重新登录后继续。' };
    case 'NOT_FOUND':
      return { tone: 'error', title: '问题或回答不存在', message: error.message };
    case 'VALIDATION_ERROR':
      return { tone: 'error', title: '请检查回答内容', message: error.message };
    case 'RATE_LIMITED':
      return { tone: 'warning', title: '操作过于频繁', message: error.message };
    case 'NETWORK_ERROR':
      return { tone: 'error', title: '无法连接服务器', message: error.message };
    default:
      return { tone: 'error', title: fallbackTitle, message: error.message };
  }
}

export function isAuthExpiredError(error: unknown): boolean {
  return isApiError(error) && error.code === 'AUTH_REQUIRED';
}

export function isForbiddenError(error: unknown): boolean {
  return isApiError(error) && error.code === 'FORBIDDEN';
}

export function isNotFoundError(error: unknown): boolean {
  return isApiError(error) && error.code === 'NOT_FOUND';
}

export function errorMessage(error: unknown): string {
  return isApiError(error) ? error.message : '请稍后重试。';
}
