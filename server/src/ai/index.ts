import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/client.js';
import { requestDedup } from '../db/schema.js';
import { HttpProvider } from './http.js';
import { MockProvider } from './mock.js';
import { type AiProvider, type AiStreamListener, chunkText } from './provider.js';
import { AI_SCENES, type AiRequest, type AiResponse } from './types.js';

export interface CreateAiProviderOptions {
  db: Database;
  config: AppConfig;
}

const snapshotSchema = z.object({
  request_id: z.string(),
  message_id: z.string(),
  scene: z.string(),
  content: z.string(),
  status: z.enum(['success', 'failed']),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

function readSnapshot(db: Database, requestId: string): AiResponse | null {
  const row = db
    .select()
    .from(requestDedup)
    .where(eq(requestDedup.requestId, requestId))
    .get();
  if (!row) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(row.responseSnapshot);
  } catch {
    return null;
  }

  const parsed = snapshotSchema.safeParse(payload);
  if (!parsed.success) return null;
  if (!AI_SCENES.includes(parsed.data.scene as AiResponse['scene'])) return null;

  return parsed.data as AiResponse;
}

/** 快照只在生成成功后写入；同一 request_id 重复成功时以最新内容覆盖（可修复损坏快照） */
function writeSnapshot(db: Database, requestId: string, response: AiResponse): void {
  db.insert(requestDedup)
    .values({
      requestId,
      scene: response.scene,
      responseSnapshot: JSON.stringify(response),
    })
    .onConflictDoUpdate({
      target: requestDedup.requestId,
      set: { scene: response.scene, responseSnapshot: JSON.stringify(response) },
    })
    .run();
}

/**
 * 按 request_id 去重：命中直接复用快照（流式时把缓存内容分段回调），
 * 未命中则在成功后写入快照，供重试与幂等复用。
 */
function withDedup(inner: AiProvider, db: Database): AiProvider {
  return {
    async generate(request: AiRequest): Promise<AiResponse> {
      const cached = readSnapshot(db, request.request_id);
      if (cached) return cached;

      const response = await inner.generate(request);
      writeSnapshot(db, request.request_id, response);
      return response;
    },

    async stream(request: AiRequest, onEvent: AiStreamListener): Promise<AiResponse> {
      const cached = readSnapshot(db, request.request_id);
      if (cached) {
        for (const chunk of chunkText(cached.content)) {
          onEvent({ type: 'delta', text: chunk });
        }
        return cached;
      }

      const response = await inner.stream(request, onEvent);
      writeSnapshot(db, request.request_id, response);
      return response;
    },
  };
}

/** 按 AI_PROVIDER 选择实现，业务代码无需感知具体算法服务 */
export function createAiProvider(options: CreateAiProviderOptions): AiProvider {
  const { config } = options;
  const inner: AiProvider =
    config.aiProvider === 'http'
      ? new HttpProvider({
          baseUrl: config.aiServiceUrl,
          token: config.aiServiceToken,
          timeoutMs: config.aiRequestTimeoutMs,
        })
      : new MockProvider({
          chunkDelayMs: config.aiMockChunkDelayMs,
          failRate: config.aiMockFailRate,
        });

  return withDedup(inner, options.db);
}

export { HttpProvider } from './http.js';
export { MockProvider } from './mock.js';
export * from './provider.js';
export * from './types.js';
