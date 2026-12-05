import { isApiError } from '../../api/client';
import type { FormAlertTone } from '../../design';

export interface QuestionAlert {
  tone: FormAlertTone;
  title: string;
  message?: string;
}

function withMessage(alert: QuestionAlert, message: string): QuestionAlert {
  return message === alert.title ? alert : { ...alert, message };
}

/**
 * 提问提交失败的归类提示：区分限流、无权限、目标不存在、登录失效、网络异常与校验错误。
 * 后端 message 优先展示，缺失时由 client 的兜底文案补齐。
 */
export function describeQuestionError(error: unknown): QuestionAlert {
  if (!isApiError(error)) {
    return { tone: 'error', title: '提交失败', message: '请稍后重试。' };
  }

  switch (error.code) {
    case 'RATE_LIMITED':
      return withMessage({ tone: 'warning', title: '提问过于频繁' }, error.message);
    case 'FORBIDDEN':
      return withMessage({ tone: 'warning', title: '无权限提交' }, error.message);
    case 'NOT_FOUND':
      return withMessage({ tone: 'error', title: '找不到这个提问箱' }, error.message);
    case 'AUTH_REQUIRED':
      return withMessage({ tone: 'warning', title: '登录已失效' }, '请重新登录后再提交。');
    case 'NETWORK_ERROR':
      return withMessage({ tone: 'error', title: '无法连接服务器' }, error.message);
    case 'VALIDATION_ERROR':
      return withMessage({ tone: 'error', title: '请检查问题内容' }, error.message);
    default:
      return withMessage({ tone: 'error', title: '提交失败' }, error.message);
  }
}

/** 是否为「用户不存在」，用于展示 404 状态而非通用错误 */
export function isNotFoundError(error: unknown): boolean {
  return isApiError(error) && error.code === 'NOT_FOUND';
}
