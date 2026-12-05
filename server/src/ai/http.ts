import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import {
  type AiProvider,
  type AiStreamListener,
  algorithmError,
  chunkText,
  successResponse,
  toWirePayload,
} from './provider.js';
import { AI_SCENES, type AiRequest, type AiResponse } from './types.js';

export interface HttpProviderOptions {
  baseUrl: string;
  token: string;
  timeoutMs: number;
  /** 便于测试注入；默认使用全局 fetch */
  fetchImpl?: typeof fetch;
}

/** 算法服务响应报文：公共字段 request_id / message_id / scene / content / status / error */
const algorithmResponseSchema = z.object({
  request_id: z.string().optional(),
  message_id: z.string().optional(),
  scene: z.string().optional(),
  content: z.string().optional(),
  status: z.string().optional(),
  error: z
    .object({ code: z.string().optional(), message: z.string().optional() })
    .nullish(),
});

function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name } = error as { name?: unknown };
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * 真实算法服务实现：`POST {AI_SERVICE_URL}/generate` + Bearer 鉴权。
 * 流式当前为「整体获取后分段回调」；真实流式协议确定后只需替换 stream 内部实现。
 */
export class HttpProvider implements AiProvider {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(request: AiRequest): Promise<AiResponse> {
    return this.call(request);
  }

  async stream(request: AiRequest, onEvent: AiStreamListener): Promise<AiResponse> {
    // 扩展点：算法团队确定流式协议后改为读取响应流并逐段回调
    const response = await this.call(request);
    for (const chunk of chunkText(response.content)) {
      onEvent({ type: 'delta', text: chunk });
    }
    return response;
  }

  private async call(request: AiRequest): Promise<AiResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/generate`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.token.length > 0 ? { authorization: `Bearer ${this.token}` } : {}),
          },
          body: JSON.stringify(toWirePayload(request)),
          signal: controller.signal,
        });
      } catch (cause) {
        if (isAbortError(cause)) {
          throw new AppError('AI_TIMEOUT', undefined, { cause });
        }
        throw new AppError('AI_SERVICE_ERROR', undefined, { cause });
      }

      if (!response.ok) {
        throw new AppError('AI_SERVICE_ERROR', `算法服务返回异常状态（${response.status}）`);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (cause) {
        throw new AppError('AI_SERVICE_ERROR', '算法服务响应不是合法 JSON', { cause });
      }

      const parsed = algorithmResponseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new AppError('AI_SERVICE_ERROR', '算法服务响应结构不符合契约');
      }

      const body = parsed.data;
      if (body.status === 'failed' || body.error) {
        throw algorithmError(body.error?.code, body.error?.message);
      }

      const scene = body.scene && AI_SCENES.includes(body.scene as AiRequest['scene'])
        ? (body.scene as AiRequest['scene'])
        : request.scene;

      return successResponse(request, body.content ?? '', { messageId: body.message_id, scene });
    } finally {
      clearTimeout(timer);
    }
  }
}
