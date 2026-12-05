/**
 * 统一 API 客户端。
 * - 所有请求带 `credentials: 'include'`（登录态在 httpOnly Cookie `ai_box_token` 中）
 * - 成功响应解包 `{ data }`
 * - 错误响应归一化为 ApiError：`{ code, message, requestId, details, status }`
 * - `AUTH_REQUIRED`（401）统一触发登录态失效处理
 */

const API_BASE = '/api';

/** 后端 message 缺失时的兜底文案，与后端错误码一一对应 */
const FALLBACK_MESSAGES: Record<string, string> = {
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
  INTERNAL: '服务器暂时不可用，请稍后重试',
  NETWORK_ERROR: '网络连接失败，请检查网络后重试',
  STREAM_INTERRUPTED: '回复生成中断，请重试',
};

/** 前端自行产生的错误码（后端不会返回） */
export const CLIENT_ERROR_CODES = {
  NETWORK_ERROR: 'NETWORK_ERROR',
  STREAM_INTERRUPTED: 'STREAM_INTERRUPTED',
} as const;

export interface ApiErrorInit {
  code: string;
  message: string;
  requestId: string | null;
  details: Record<string, unknown> | null;
  status: number;
}

export class ApiError extends Error implements ApiErrorInit {
  readonly code: string;
  readonly requestId: string | null;
  readonly details: Record<string, unknown> | null;
  readonly status: number;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.code = init.code;
    this.requestId = init.requestId;
    this.details = init.details;
    this.status = init.status;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fallbackCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'VALIDATION_ERROR';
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
      return status >= 500 ? 'INTERNAL' : 'VALIDATION_ERROR';
  }
}

function readRequestId(response: Response, errorBody: Record<string, unknown> | null): string | null {
  if (errorBody && typeof errorBody.request_id === 'string') {
    return errorBody.request_id;
  }
  const header = response.headers.get('x-request-id');
  return header && header.length > 0 ? header : null;
}

function toApiError(payload: unknown, response: Response): ApiError {
  const errorBody = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
  const code =
    errorBody && typeof errorBody.code === 'string' && errorBody.code.length > 0
      ? errorBody.code
      : fallbackCodeForStatus(response.status);
  const message =
    errorBody && typeof errorBody.message === 'string' && errorBody.message.length > 0
      ? errorBody.message
      : (FALLBACK_MESSAGES[code] ?? `请求失败（HTTP ${response.status}）`);
  const details = errorBody && isRecord(errorBody.details) ? errorBody.details : null;

  return new ApiError({
    code,
    message,
    requestId: readRequestId(response, errorBody),
    details,
    status: response.status,
  });
}

/** 提取 `details.fields`（后端 Zod 校验的「字段路径 → 提示」映射） */
export function getFieldErrors(error: unknown): Record<string, string> {
  if (!isApiError(error) || !error.details) {
    return {};
  }
  const fields = error.details.fields;
  if (!isRecord(fields)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'string' && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/** 由路由层注册：清空缓存并跳转 `/login`。 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** 网络层失败（断网、连接被拒）的统一错误，供 JSON 与 SSE 请求共用 */
export function createNetworkError(): ApiError {
  return new ApiError({
    code: CLIENT_ERROR_CODES.NETWORK_ERROR,
    message: FALLBACK_MESSAGES.NETWORK_ERROR,
    requestId: null,
    details: null,
    status: 0,
  });
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 把非 2xx 响应归一化为 ApiError；`AUTH_REQUIRED` 统一触发登录态失效处理。
 * SSE 请求在流开始前也可能返回 JSON 错误体，因此与 `apiRequest` 共用本函数。
 */
export async function readApiError(response: Response): Promise<ApiError> {
  const error = toApiError(await readJsonBody(response), response);
  if (error.code === 'AUTH_REQUIRED') {
    unauthorizedHandler?.();
  }
  return error;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers, signal } = options;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    // 请求被取消时交回框架处理，不视为网络故障
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw createNetworkError();
  }

  if (!response.ok) {
    throw await readApiError(response);
  }

  const payload = await readJsonBody(response);

  if (!isRecord(payload) || !('data' in payload)) {
    throw new ApiError({
      code: 'INTERNAL',
      message: '服务器响应格式异常',
      requestId: readRequestId(response, null),
      details: null,
      status: response.status,
    });
  }

  return payload.data as T;
}
