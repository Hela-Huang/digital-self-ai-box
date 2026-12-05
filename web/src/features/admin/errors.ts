import { isApiError } from '../../api/client';
import type { NoticeTone } from './components/Notice';

export interface AdminNotice {
  tone: NoticeTone;
  title: string;
  message?: string;
  /** 状态冲突：提示刷新并由界面提供刷新入口 */
  conflict?: boolean;
}

/** 管理端写操作失败的归类提示；后端 message 优先展示 */
export function describeAdminError(error: unknown, fallbackTitle: string): AdminNotice {
  if (!isApiError(error)) {
    return { tone: 'error', title: fallbackTitle, message: '请稍后重试。' };
  }

  switch (error.code) {
    case 'CONFLICT':
      return {
        tone: 'warning',
        title: '该条数据状态已变化，请刷新',
        message: error.message,
        conflict: true,
      };
    case 'FORBIDDEN':
      return { tone: 'warning', title: '无权限执行该操作', message: error.message };
    case 'AUTH_REQUIRED':
      return { tone: 'warning', title: '登录已失效', message: '请重新登录后继续。' };
    case 'NOT_FOUND':
      return { tone: 'error', title: '目标不存在或已被移除', message: error.message };
    case 'VALIDATION_ERROR':
      return { tone: 'error', title: '请检查填写内容', message: error.message };
    case 'RATE_LIMITED':
      return { tone: 'warning', title: '操作过于频繁', message: error.message };
    case 'NETWORK_ERROR':
      return { tone: 'error', title: '无法连接服务器', message: error.message };
    default:
      return { tone: 'error', title: fallbackTitle, message: error.message };
  }
}

export function isForbiddenError(error: unknown): boolean {
  return isApiError(error) && error.code === 'FORBIDDEN';
}

export function isAuthRequiredError(error: unknown): boolean {
  return isApiError(error) && error.code === 'AUTH_REQUIRED';
}

export function errorMessage(error: unknown): string {
  return isApiError(error) ? error.message : '请稍后重试。';
}
