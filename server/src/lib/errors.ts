import { ZodError } from 'zod';

/** 统一错误码：前端按 code 分支处理，message 仅用于展示 */
export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVITE_INVALID: 'INVITE_INVALID',
  INVITE_USED: 'INVITE_USED',
  INVITE_EXPIRED: 'INVITE_EXPIRED',
  INVITE_DISABLED: 'INVITE_DISABLED',
  USERNAME_TAKEN: 'USERNAME_TAKEN',
  AUTH_INVALID_CREDENTIALS: 'AUTH_INVALID_CREDENTIALS',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  AI_TIMEOUT: 'AI_TIMEOUT',
  AI_SERVICE_ERROR: 'AI_SERVICE_ERROR',
  AI_EMPTY_OUTPUT: 'AI_EMPTY_OUTPUT',
  AI_CONTEXT_UNAVAILABLE: 'AI_CONTEXT_UNAVAILABLE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  INVITE_INVALID: 400,
  INVITE_USED: 400,
  INVITE_EXPIRED: 400,
  INVITE_DISABLED: 400,
  USERNAME_TAKEN: 409,
  AUTH_INVALID_CREDENTIALS: 401,
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
  NOT_FOUND: 404,
  CONFLICT: 409,
  AI_TIMEOUT: 504,
  AI_SERVICE_ERROR: 502,
  AI_EMPTY_OUTPUT: 502,
  AI_CONTEXT_UNAVAILABLE: 503,
  INTERNAL: 500,
};

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: '请求参数校验失败',
  INVITE_INVALID: '邀请码无效',
  INVITE_USED: '邀请码已被使用',
  INVITE_EXPIRED: '邀请码已过期',
  INVITE_DISABLED: '邀请码已停用',
  USERNAME_TAKEN: '用户名已被占用',
  AUTH_INVALID_CREDENTIALS: '账号或密码错误',
  AUTH_REQUIRED: '请先登录',
  FORBIDDEN: '无权限执行该操作',
  RATE_LIMITED: '请求过于频繁，请稍后再试',
  NOT_FOUND: '请求的资源不存在',
  CONFLICT: '资源状态冲突',
  AI_TIMEOUT: 'AI 生成超时，请稍后重试',
  AI_SERVICE_ERROR: 'AI 服务异常，请稍后重试',
  AI_EMPTY_OUTPUT: 'AI 没有返回有效内容，请重试',
  AI_CONTEXT_UNAVAILABLE: '会话上下文暂时不可用，请稍后重试',
  INTERNAL: '服务器内部错误',
};

export interface AppErrorOptions {
  /** 字段级补充信息，仅在需要时出现在响应体中 */
  details?: Record<string, unknown>;
  /** 覆盖默认 HTTP 状态码 */
  statusCode?: number;
  cause?: unknown;
}

/** 业务错误：携带统一错误码与 HTTP 状态码，由全局错误处理器转换为统一响应结构 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message?: string, options: AppErrorOptions = {}) {
    super(message ?? DEFAULT_MESSAGES[code], options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.statusCode = options.statusCode ?? STATUS_BY_CODE[code];
    this.details = options.details;
  }
}

export interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

export function buildErrorBody(error: AppError, requestId: string): ErrorResponseBody {
  const body: ErrorResponseBody = {
    error: { code: error.code, message: error.message, request_id: requestId },
  };
  if (error.details !== undefined) {
    body.error.details = error.details;
  }
  return body;
}

/** 把 Zod 的 issue 列表折叠为「字段路径 → 提示」映射，供前端做字段级展示 */
export function zodIssuesToFields(error: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_root';
    if (!(key in fields)) {
      fields[key] = issue.message;
    }
  }
  return fields;
}

function readStatusCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = (error as { statusCode?: unknown }).statusCode ?? (error as { status?: unknown }).status;
  if (typeof candidate !== 'number' || !Number.isInteger(candidate)) return null;
  return candidate >= 400 && candidate <= 599 ? candidate : null;
}

function codeForStatus(status: number): ErrorCode {
  if (status >= 500) return 'INTERNAL';
  switch (status) {
    case 401:
      return 'AUTH_REQUIRED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      // 其余 4xx（400/413/415/422 等）统一归为请求不合法
      return 'VALIDATION_ERROR';
  }
}

/**
 * 把任意异常收敛为 AppError。未知异常一律降级为 INTERNAL 且只暴露固定文案，
 * 避免把内部实现细节、SQL 或堆栈泄露给调用方。
 */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new AppError('VALIDATION_ERROR', undefined, {
      details: { fields: zodIssuesToFields(error) },
    });
  }

  const status = readStatusCode(error);
  if (status !== null) {
    const code = codeForStatus(status);
    return new AppError(code, DEFAULT_MESSAGES[code], { statusCode: status });
  }

  return new AppError('INTERNAL');
}
