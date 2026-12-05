import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpProvider } from '../src/ai/http.js';
import { MockProvider } from '../src/ai/mock.js';
import {
  CONTEXT_ITEM_MAX_LENGTH,
  CONTEXT_MAX_TOTAL_LENGTH,
  buildCorrectionRequest,
  buildGuideRequest,
  buildInboxQuestionRequest,
  buildPersonaRequest,
  chunkText,
  mapAlgorithmErrorCode,
  normalizeContext,
  toWirePayload,
} from '../src/ai/provider.js';
import { createAiProvider } from '../src/ai/index.js';
import { AI_SCENE, type AiContextMessage, type AiRequest } from '../src/ai/types.js';
import type { Database } from '../src/db/client.js';
import { requestDedup } from '../src/db/schema.js';
import { AppError } from '../src/lib/errors.js';
import { type TempDatabase, createTempDatabase, testConfig } from './helpers.js';

const OWNER = 'usr_owner';
const ASKER = 'usr_asker';

function context(...contents: string[]): AiContextMessage[] {
  return contents.map((content, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content,
  }));
}

function questionRequest(message = '我该怎么开始？', ctx: AiContextMessage[] = []): AiRequest {
  return buildPersonaRequest(AI_SCENE.PERSONA_QUESTION, {
    requestId: 'req_q1',
    ownerUserId: OWNER,
    sessionId: 'conv_1',
    message,
    context: ctx,
  });
}

function chatRequest(message = '今天有点累', ctx: AiContextMessage[] = []): AiRequest {
  return buildPersonaRequest(AI_SCENE.PERSONA_CHAT, {
    requestId: 'req_c1',
    ownerUserId: OWNER,
    sessionId: 'conv_1',
    message,
    context: ctx,
  });
}

function correctionRequest(correction = '不对，我更喜欢直接一点'): AiRequest {
  return buildCorrectionRequest({
    requestId: 'req_x1',
    ownerUserId: OWNER,
    sessionId: 'conv_1',
    originalQuestion: '我该怎么开始？',
    originalAnswer: '先做计划吧',
    correction,
    context: context('我该怎么开始？', '先做计划吧'),
  });
}

function inboxRequest(message = '你平时怎么安排时间？'): AiRequest {
  return buildInboxQuestionRequest({
    requestId: 'req_i1',
    ownerUserId: OWNER,
    questionId: 'qst_1',
    message,
    askerUserId: ASKER,
    isAnonymous: true,
    context: [],
  });
}

function guideRequest(stage = 'opening'): AiRequest {
  return buildGuideRequest({
    requestId: 'req_g1',
    ownerUserId: OWNER,
    sessionId: 'conv_1',
    stage,
    trigger: 'first_entry',
    context: [],
  });
}

describe('ai/provider 请求组装', () => {
  it('A1 与 A3 请求携带公共字段与 message', () => {
    const payload = toWirePayload(questionRequest('我该怎么开始？', context('你好')));

    expect(payload).toMatchObject({
      request_id: 'req_q1',
      scene: AI_SCENE.PERSONA_QUESTION,
      owner_user_id: OWNER,
      session_id: 'conv_1',
      message: '我该怎么开始？',
    });
    expect(payload.context).toEqual([{ role: 'user', content: '你好' }]);

    const chat = toWirePayload(chatRequest());
    expect(chat.scene).toBe(AI_SCENE.PERSONA_CHAT);
    expect(chat.message).toBe('今天有点累');
  });

  it('A2 请求携带 original_question / original_answer / correction', () => {
    const payload = toWirePayload(correctionRequest());

    expect(payload).toMatchObject({
      scene: AI_SCENE.PERSONA_CORRECTION,
      owner_user_id: OWNER,
      original_question: '我该怎么开始？',
      original_answer: '先做计划吧',
      correction: '不对，我更喜欢直接一点',
    });
    expect(payload).not.toHaveProperty('message');
  });

  it('A4 请求的 owner_user_id 恒为箱主，提问者只出现在 asker_user_id', () => {
    const payload = toWirePayload(inboxRequest());

    expect(payload.owner_user_id).toBe(OWNER);
    expect(payload.owner_user_id).not.toBe(ASKER);
    expect(payload).toMatchObject({
      scene: AI_SCENE.INBOX_QUESTION,
      question_id: 'qst_1',
      message: '你平时怎么安排时间？',
      asker_user_id: ASKER,
      is_anonymous: true,
    });
  });

  it('A5 请求携带 stage 与 trigger', () => {
    const payload = toWirePayload(guideRequest('deepening'));

    expect(payload).toMatchObject({
      scene: AI_SCENE.PERSONA_GUIDE,
      owner_user_id: OWNER,
      stage: 'deepening',
      trigger: 'first_entry',
    });
  });

  it('上下文单条截断到 2000 字，总长超限从最旧开始丢弃', () => {
    const long = 'x'.repeat(CONTEXT_ITEM_MAX_LENGTH + 500);
    const items = normalizeContext([
      { role: 'user', content: long },
      { role: 'assistant', content: long },
      { role: 'user', content: long },
      { role: 'assistant', content: long },
      { role: 'user', content: long },
    ]);

    expect(items).toHaveLength(4);
    expect(items[0]?.content).toHaveLength(CONTEXT_ITEM_MAX_LENGTH);
    const total = items.reduce((sum, item) => sum + item.content.length, 0);
    expect(total).toBeLessThanOrEqual(CONTEXT_MAX_TOTAL_LENGTH);
  });

  it('上下文只保留最近 20 条', () => {
    const items = normalizeContext(
      Array.from({ length: 25 }, (_unused, index) => ({
        role: 'user' as const,
        content: `第 ${index} 条`,
      })),
    );

    expect(items).toHaveLength(20);
    expect(items[0]?.content).toBe('第 5 条');
    expect(items[19]?.content).toBe('第 24 条');
  });

  it('上下文非法时抛 AI_CONTEXT_UNAVAILABLE', () => {
    expect(() => normalizeContext(undefined)).toThrowError(AppError);
    try {
      normalizeContext('not-an-array');
      expect.unreachable();
    } catch (error) {
      expect((error as AppError).code).toBe('AI_CONTEXT_UNAVAILABLE');
      expect((error as AppError).statusCode).toBe(503);
    }
  });

  it('分段大小落在 12–20 字且拼接后与原文一致', () => {
    const text = '这是一段用于验证分段逻辑的中文回复内容，需要足够长才能被切成多段。';
    const chunks = chunkText(text);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(Array.from(chunk).length).toBeGreaterThanOrEqual(12);
      expect(Array.from(chunk).length).toBeLessThanOrEqual(20);
    }
    expect(chunks.join('')).toBe(text);
  });

  it('算法错误码映射到统一错误码', () => {
    expect(mapAlgorithmErrorCode('TIMEOUT')).toBe('AI_TIMEOUT');
    expect(mapAlgorithmErrorCode('model_error')).toBe('AI_SERVICE_ERROR');
    expect(mapAlgorithmErrorCode('EMPTY_OUTPUT')).toBe('AI_EMPTY_OUTPUT');
    expect(mapAlgorithmErrorCode('CONTEXT_UNAVAILABLE')).toBe('AI_CONTEXT_UNAVAILABLE');
    expect(mapAlgorithmErrorCode('SOMETHING_ELSE')).toBe('AI_SERVICE_ERROR');
    expect(mapAlgorithmErrorCode(undefined)).toBe('AI_SERVICE_ERROR');
  });
});

describe('ai/mock 五类场景回复', () => {
  const provider = new MockProvider({ chunkDelayMs: 0 });

  it('A1 结合上下文回答提问', async () => {
    const response = await provider.generate(questionRequest('我该怎么开始？', context('我想学写作')));

    expect(response.status).toBe('success');
    expect(response.scene).toBe(AI_SCENE.PERSONA_QUESTION);
    expect(response.request_id).toBe('req_q1');
    expect(response.message_id).toMatch(/^msg_/);
    expect(response.error).toBeNull();
    expect(response.content).toContain('我该怎么开始？');
    expect(response.content).toContain('我想学写作');
  });

  it('A3 结合上下文回应闲聊', async () => {
    const response = await provider.generate(chatRequest('今天有点累', context('在忙项目')));

    expect(response.scene).toBe(AI_SCENE.PERSONA_CHAT);
    expect(response.content).toContain('今天有点累');
    expect(response.content).toContain('在忙项目');
  });

  it('A2 明确体现已采纳纠正', async () => {
    const response = await provider.generate(correctionRequest('不对，我更喜欢直接一点'));

    expect(response.scene).toBe(AI_SCENE.PERSONA_CORRECTION);
    expect(response.content).toContain('已采纳');
    expect(response.content).toContain('不对，我更喜欢直接一点');
    expect(response.content).toContain('先做计划吧');
  });

  it('A4 以箱主口吻回答他人提问', async () => {
    const response = await provider.generate(inboxRequest());

    expect(response.scene).toBe(AI_SCENE.INBOX_QUESTION);
    expect(response.content).toContain('提问箱主人');
    expect(response.content).toContain('你平时怎么安排时间？');
  });

  it('A5 生成引导式提问', async () => {
    const response = await provider.generate(guideRequest());

    expect(response.scene).toBe(AI_SCENE.PERSONA_GUIDE);
    expect(response.content).toContain('AI 分身');
    expect(response.content.endsWith('？')).toBe(true);
  });

  it('流式按段回调且拼接后等于最终内容', async () => {
    const deltas: string[] = [];
    const response = await provider.stream(chatRequest(), (event) => {
      expect(event.type).toBe('delta');
      deltas.push(event.text);
    });

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join('')).toBe(response.content);
  });
});

describe('ai/mock 故障注入', () => {
  const provider = new MockProvider({ chunkDelayMs: 0 });

  async function codeOf(request: AiRequest): Promise<string> {
    try {
      await provider.generate(request);
    } catch (error) {
      return (error as AppError).code;
    }
    return 'NO_ERROR';
  }

  it('[[mock:fail]] 触发 AI_SERVICE_ERROR(502)', async () => {
    expect(await codeOf(chatRequest('你好 [[mock:fail]]'))).toBe('AI_SERVICE_ERROR');
  });

  it('[[mock:timeout]] 触发 AI_TIMEOUT(504)', async () => {
    expect(await codeOf(chatRequest('你好 [[mock:timeout]]'))).toBe('AI_TIMEOUT');
  });

  it('[[mock:empty]] 触发 AI_EMPTY_OUTPUT(502)', async () => {
    expect(await codeOf(chatRequest('你好 [[mock:empty]]'))).toBe('AI_EMPTY_OUTPUT');
  });

  it('纠正内容中的标记同样触发故障', async () => {
    expect(await codeOf(correctionRequest('不对 [[mock:fail]]'))).toBe('AI_SERVICE_ERROR');
  });

  it('AI_MOCK_FAIL_RATE 为 1 时必然失败', async () => {
    const alwaysFail = new MockProvider({ chunkDelayMs: 0, failRate: 1 });
    await expect(alwaysFail.generate(chatRequest())).rejects.toMatchObject({
      code: 'AI_SERVICE_ERROR',
    });
  });

  it('故障注入在流式中同样生效且不产生 delta', async () => {
    const deltas: string[] = [];
    await expect(
      provider.stream(chatRequest('你好 [[mock:fail]]'), (event) => deltas.push(event.text)),
    ).rejects.toMatchObject({ code: 'AI_SERVICE_ERROR' });
    expect(deltas).toHaveLength(0);
  });
});

describe('ai/index request_id 去重', () => {
  let temp: TempDatabase;
  let db: Database;

  beforeEach(() => {
    temp = createTempDatabase();
    db = temp.connection.db;
  });

  afterEach(() => {
    temp.cleanup();
  });

  function provider() {
    return createAiProvider({
      db,
      config: testConfig({ AI_PROVIDER: 'mock', AI_MOCK_CHUNK_DELAY_MS: '0' }),
    });
  }

  it('未命中时调用算法并在成功后写入快照', async () => {
    const ai = provider();

    const response = await ai.generate(questionRequest());

    expect(response.content.length).toBeGreaterThan(0);
    const rows = db.select().from(requestDedup).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.requestId).toBe('req_q1');
    expect(rows[0]?.scene).toBe(AI_SCENE.PERSONA_QUESTION);
    expect(JSON.parse(rows[0]!.responseSnapshot).content).toBe(response.content);
  });

  it('命中时直接复用快照，不再调用算法', async () => {
    const ai = provider();
    const first = await ai.generate(questionRequest());

    // 同一 request_id 但内容带故障标记：仍然返回缓存，说明未再次调用算法
    const cached = await ai.generate(questionRequest('换个说法 [[mock:fail]]'));

    expect(cached).toEqual(first);
    expect(db.select().from(requestDedup).all()).toHaveLength(1);
  });

  it('流式命中时把缓存内容分段回调', async () => {
    const ai = provider();
    const first = await ai.generate(questionRequest());

    const deltas: string[] = [];
    const cached = await ai.stream(questionRequest('换个说法 [[mock:fail]]'), (event) => {
      deltas.push(event.text);
    });

    expect(cached).toEqual(first);
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join('')).toBe(first.content);
  });

  it('生成失败不写入快照，可基于同一 request_id 重试', async () => {
    const ai = provider();

    await expect(ai.generate(chatRequest('你好 [[mock:fail]]'))).rejects.toMatchObject({
      code: 'AI_SERVICE_ERROR',
    });
    expect(db.select().from(requestDedup).all()).toHaveLength(0);

    const retry = await ai.generate(chatRequest('你好'));
    expect(retry.content.length).toBeGreaterThan(0);
    expect(db.select().from(requestDedup).all()).toHaveLength(1);
  });

  it('不同 request_id 各自缓存，互不影响', async () => {
    const ai = provider();

    await ai.generate(questionRequest());
    await ai.generate(chatRequest());

    const ids = db
      .select()
      .from(requestDedup)
      .all()
      .map((row) => row.requestId)
      .sort();
    expect(ids).toEqual(['req_c1', 'req_q1']);
  });

  it('快照内容损坏时按未命中处理并覆盖写入', async () => {
    db.insert(requestDedup)
      .values({ requestId: 'req_q1', scene: AI_SCENE.PERSONA_QUESTION, responseSnapshot: '{oops' })
      .run();

    const ai = provider();
    const response = await ai.generate(questionRequest());

    expect(response.content.length).toBeGreaterThan(0);
    const row = db.select().from(requestDedup).where(eq(requestDedup.requestId, 'req_q1')).get();
    expect(JSON.parse(row!.responseSnapshot).content).toBe(response.content);
  });
});

describe('ai/http 算法服务调用', () => {
  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('按约定地址、Bearer 鉴权与报文字段调用算法服务', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000/',
      token: 'secret-token',
      timeoutMs: 1000,
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedInit = init;
        return jsonResponse({ content: '来自算法服务的回答', message_id: 'msg_algo_1' });
      },
    });

    const response = await provider.generate(inboxRequest());

    expect(capturedUrl).toBe('http://algo.local:4000/generate');
    expect(capturedInit?.method).toBe('POST');
    expect((capturedInit?.headers as Record<string, string>).authorization).toBe('Bearer secret-token');
    const body = JSON.parse(String(capturedInit?.body));
    expect(body).toMatchObject({
      request_id: 'req_i1',
      scene: AI_SCENE.INBOX_QUESTION,
      owner_user_id: OWNER,
      question_id: 'qst_1',
      asker_user_id: ASKER,
    });

    expect(response.content).toBe('来自算法服务的回答');
    expect(response.message_id).toBe('msg_algo_1');
    expect(response.status).toBe('success');
    expect(response.error).toBeNull();
  });

  it('算法返回失败状态时映射为统一错误码', async () => {
    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000',
      token: '',
      timeoutMs: 1000,
      fetchImpl: async () =>
        jsonResponse({ status: 'failed', error: { code: 'TIMEOUT', message: '生成超时' } }),
    });

    await expect(provider.generate(chatRequest())).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      statusCode: 504,
    });
  });

  it('非 2xx 响应映射为 AI_SERVICE_ERROR', async () => {
    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000',
      token: '',
      timeoutMs: 1000,
      fetchImpl: async () => jsonResponse({ content: '' }, 500),
    });

    await expect(provider.generate(chatRequest())).rejects.toMatchObject({
      code: 'AI_SERVICE_ERROR',
      statusCode: 502,
    });
  });

  it('响应内容为空映射为 AI_EMPTY_OUTPUT', async () => {
    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000',
      token: '',
      timeoutMs: 1000,
      fetchImpl: async () => jsonResponse({ content: '   ' }),
    });

    await expect(provider.generate(chatRequest())).rejects.toMatchObject({
      code: 'AI_EMPTY_OUTPUT',
      statusCode: 502,
    });
  });

  it('超过 AI_REQUEST_TIMEOUT_MS 映射为 AI_TIMEOUT', async () => {
    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000',
      token: '',
      timeoutMs: 50,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    });

    await expect(provider.generate(chatRequest())).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
      statusCode: 504,
    });
  });

  it('流式先整体获取再分段回调', async () => {
    const provider = new HttpProvider({
      baseUrl: 'http://algo.local:4000',
      token: '',
      timeoutMs: 1000,
      fetchImpl: async () => jsonResponse({ content: '这是一段来自算法服务的长回答内容，用于验证分段回调。' }),
    });

    const deltas: string[] = [];
    const response = await provider.stream(chatRequest(), (event) => deltas.push(event.text));

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join('')).toBe(response.content);
  });
});
