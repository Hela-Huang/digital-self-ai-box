import { isApiError } from '../../api/client';
import type { FormAlertTone } from '../../design';

export interface AuthAlert {
  tone: FormAlertTone;
  title: string;
  message?: string;
}

function withMessage(alert: AuthAlert, message: string): AuthAlert {
  return message === alert.title ? alert : { ...alert, message };
}

/**
 * 把接口错误归类为可读提示：区分凭证错误、邀请码问题、限流与网络异常。
 * 后端 message 优先展示，缺失时由 client 的兜底文案补齐。
 */
export function describeAuthError(error: unknown, fallbackTitle: string): AuthAlert {
  if (!isApiError(error)) {
    return { tone: 'error', title: fallbackTitle, message: '请稍后重试。' };
  }

  if (error.code.startsWith('INVITE_')) {
    return withMessage({ tone: 'error', title: '邀请码不可用' }, error.message);
  }

  switch (error.code) {
    case 'AUTH_INVALID_CREDENTIALS':
      return withMessage({ tone: 'error', title: '账号或密码错误' }, error.message);
    case 'USERNAME_TAKEN':
      return withMessage({ tone: 'error', title: '用户名已被占用' }, error.message);
    case 'RATE_LIMITED':
      return withMessage({ tone: 'warning', title: '操作过于频繁' }, error.message);
    case 'NETWORK_ERROR':
      return withMessage({ tone: 'error', title: '无法连接服务器' }, error.message);
    case 'VALIDATION_ERROR':
      return withMessage({ tone: 'error', title: '请检查表单填写' }, error.message);
    default:
      return withMessage({ tone: 'error', title: fallbackTitle }, error.message);
  }
}
