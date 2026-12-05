import { isApiError } from '../../api/client';
import type { PersonaNotice } from './personaStore';

/** 错误码 → 可读标题；后端 message 作为补充说明展示 */
const ERROR_TITLES: Record<string, string> = {
  VALIDATION_ERROR: '请检查输入内容',
  AUTH_REQUIRED: '登录已失效',
  FORBIDDEN: '无权限执行该操作',
  NOT_FOUND: '请求的资源不存在',
  CONFLICT: '资源状态冲突',
  RATE_LIMITED: '操作过于频繁',
  AI_TIMEOUT: 'AI 生成超时',
  AI_SERVICE_ERROR: 'AI 服务异常',
  AI_EMPTY_OUTPUT: 'AI 没有返回有效内容',
  AI_CONTEXT_UNAVAILABLE: '会话上下文暂时不可用',
  NETWORK_ERROR: '无法连接服务器',
  STREAM_INTERRUPTED: '回复生成中断',
  INTERNAL: '服务器暂时不可用',
};

/** 把接口错误归类为可读提示：限流用警示语气，其余为错误 */
export function describePersonaError(error: unknown, fallbackTitle: string): PersonaNotice {
  if (!isApiError(error)) {
    return { tone: 'error', title: fallbackTitle, message: '请稍后重试。' };
  }

  const codeTitle = ERROR_TITLES[error.code];
  // 后端文案已包含错误码语义时，标题改用操作语境，避免同一句话出现两次
  const title = codeTitle && !error.message.startsWith(codeTitle) ? codeTitle : fallbackTitle;

  return {
    tone: error.code === 'RATE_LIMITED' ? 'warning' : 'error',
    title,
    message: error.message,
  };
}
