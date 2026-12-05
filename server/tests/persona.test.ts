import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiProvider, AiStreamListener } from '../src/ai/provider.js';
import { AI_SCENE } from '../src/ai/types.js';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import { conversations, messages, questions } from '../src/db/schema.js';
import { AppError } from '../src/lib/errors.js';
import { newId } from '../src/lib/ids.js';
import { type TempDatabase, createTempDatabase, seedInvite, testConfig } from './helpers.js';

let temp: TempDatabase;
let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  temp = createTempDatabase();
  db = temp.connection.db;
  app = await buildApp({
    connection: temp.connection,
    logger: false,
    config: testConfig({ AI_PROVIDER: 'mock', AI_MOCK_CHUNK_DELAY_MS: '0' }),
  });
});

afterEach(async () => {
  await app.close();
  temp.cleanup();
});

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(body: string): SseEvent[] {
  return body
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? '';
      const data = lines.find((line) => line.startsWith('data:'))?.slice(5).trim() ?? '{}';
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
}

function sessionCookie(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first).split(';')[0] as string;
}

async function registerUser(username: string): Promise<{ cookie: string; userId: string }> {
  const code = seedInvite(db);
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'password1', invite_code: code },
  });
  return { cookie: sessionCookie(response), userId: response.json().data.user.id };
}

function post(url: string, cookie: string, payload?: Record<string, unknown>) {
  return app.inject({ method: 'POST', url, headers: { cookie }, payload });
}

function get(url: string, cookie: string) {
  return app.inject({ method: 'GET', url, headers: { cookie } });
}

async function createSession(cookie: string): Promise<string> {
  const response = await post('/api/persona/sessions', cookie, {});
  return response.json().data.session.id;
}

describe('分身会话', () => {
  it('创建会话返回 201 与契约字段', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/sessions', cookie, {});
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['session']);
    expect(Object.keys(body.data.session).sort()).toEqual([
      'created_at',
      'id',
      'title',
      'updated_at',
    ]);
    expect(body.data.session.id).toMatch(/^conv_/);
    expect(Number.isNaN(Date.parse(body.data.session.created_at))).toBe(false);
    expect(Number.isNaN(Date.parse(body.data.session.updated_at))).toBe(false);
  });

  it('会话列表按 updated_at 倒序且只包含本人会话', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const first = await createSession(alice.cookie);
    const second = await createSession(alice.cookie);
    await createSession(bob.cookie);

    // 明确拉开时间差，避免同毫秒写入导致顺序不确定
    db.update(conversations)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(conversations.id, first))
      .run();

    const response = await get('/api/persona/sessions', alice.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.sessions.map((item: { id: string }) => item.id)).toEqual([
      first,
      second,
    ]);
  });

  it('未登录访问返回 AUTH_REQUIRED', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/persona/sessions', payload: {} });
    const list = await app.inject({ method: 'GET', url: '/api/persona/sessions' });

    expect(created.statusCode).toBe(401);
    expect(created.json().error.code).toBe('AUTH_REQUIRED');
    expect(list.statusCode).toBe(401);
  });
});

describe('POST /api/persona/chat/sync', () => {
  it('成功落库用户消息与 AI 消息，并按时间升序回读', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const first = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '我该怎么开始？',
    });
    const second = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '今天有点累',
    });

    expect(first.statusCode).toBe(200);
    expect(Object.keys(first.json().data).sort()).toEqual(['assistant_message', 'user_message']);
    expect(first.json().data.user_message).toMatchObject({
      sender_type: 'user',
      content: '我该怎么开始？',
      scene: AI_SCENE.PERSONA_QUESTION,
      status: 'success',
      conversation_id: sessionId,
      reply_to_message_id: null,
    });
    expect(first.json().data.assistant_message).toMatchObject({
      sender_type: 'assistant',
      scene: AI_SCENE.PERSONA_QUESTION,
      status: 'success',
    });
    expect(first.json().data.assistant_message.content.length).toBeGreaterThan(0);
    expect(first.json().data.assistant_message.request_id).toMatch(/^req_/);
    expect(second.json().data.user_message.scene).toBe(AI_SCENE.PERSONA_CHAT);

    const messages = await get(`/api/persona/sessions/${sessionId}/messages`, cookie);
    const list = messages.json().data.messages as Array<Record<string, unknown>>;

    expect(messages.statusCode).toBe(200);
    expect(list).toHaveLength(4);
    expect(list.map((item) => item.sender_type)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(list[0]?.content).toBe('我该怎么开始？');
    const times = list.map((item) => Date.parse(String(item.created_at)));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual([
        'content',
        'conversation_id',
        'created_at',
        'id',
        'reply_to_message_id',
        'request_id',
        'scene',
        'sender_type',
        'status',
      ]);
    }
  });

  it('省略 session_id 时复用最近更新的会话', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const response = await post('/api/persona/chat/sync', cookie, { message: '你好' });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.user_message.conversation_id).toBe(sessionId);
    expect(db.select().from(conversations).all()).toHaveLength(1);
  });

  it('没有会话时自动创建', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/chat/sync', cookie, { message: '你好' });

    expect(response.statusCode).toBe(200);
    expect(db.select().from(conversations).all()).toHaveLength(1);
  });

  it('空输入与超长输入返回 VALIDATION_ERROR', async () => {
    const { cookie } = await registerUser('alice');

    const blank = await post('/api/persona/chat/sync', cookie, { message: '   ' });
    const empty = await post('/api/persona/chat/sync', cookie, { message: '' });
    const tooLong = await post('/api/persona/chat/sync', cookie, { message: 'x'.repeat(2001) });

    for (const response of [blank, empty, tooLong]) {
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
      expect(response.json().error.details.fields.message).toBeTruthy();
    }
    expect(db.select().from(messages).all()).toHaveLength(0);
  });

  it('生成失败时用户消息保留且 AI 消息标记为 failed', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const response = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '你好 [[mock:fail]]',
    });

    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe('AI_SERVICE_ERROR');
    expect(response.json().error.request_id).toBe(response.headers['x-request-id']);

    const stored = db.select().from(messages).all();
    expect(stored).toHaveLength(2);
    const user = stored.find((row) => row.senderType === 'user');
    const assistant = stored.find((row) => row.senderType === 'assistant');
    expect(user?.status).toBe('success');
    expect(user?.content).toBe('你好 [[mock:fail]]');
    expect(assistant?.status).toBe('failed');
    expect(assistant?.content).toBe('');
  });

  it('超时注入返回 AI_TIMEOUT(504)', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/chat/sync', cookie, {
      message: '你好 [[mock:timeout]]',
    });

    expect(response.statusCode).toBe(504);
    expect(response.json().error.code).toBe('AI_TIMEOUT');
  });

  it('访问他人会话返回 FORBIDDEN，不存在的会话返回 NOT_FOUND', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const sessionId = await createSession(alice.cookie);

    const forbidden = await post('/api/persona/chat/sync', bob.cookie, {
      session_id: sessionId,
      message: '你好',
    });
    const notFound = await post('/api/persona/chat/sync', bob.cookie, {
      session_id: 'conv_missing',
      message: '你好',
    });
    const forbiddenMessages = await get(`/api/persona/sessions/${sessionId}/messages`, bob.cookie);
    const notFoundMessages = await get('/api/persona/sessions/conv_missing/messages', bob.cookie);

    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
    expect(forbiddenMessages.statusCode).toBe(403);
    expect(notFoundMessages.statusCode).toBe(404);
    expect(db.select().from(messages).all()).toHaveLength(0);
  });
});

describe('POST /api/persona/chat（SSE）', () => {
  it('事件顺序为 meta → delta → done 且 done 内容等于 delta 拼接', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const response = await post('/api/persona/chat', cookie, {
      session_id: sessionId,
      message: '我该怎么开始？',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['connection']).toBe('keep-alive');
    expect(response.headers['x-accel-buffering']).toBe('no');

    const events = parseSse(response.body);
    expect(events[0]?.event).toBe('meta');
    expect(events[events.length - 1]?.event).toBe('done');
    expect(events.slice(1, -1).every((item) => item.event === 'delta')).toBe(true);
    expect(events.filter((item) => item.event === 'done')).toHaveLength(1);

    const meta = events[0]!.data;
    expect(meta).toMatchObject({ session_id: sessionId, scene: AI_SCENE.PERSONA_QUESTION });
    expect(String(meta.message_id)).toMatch(/^msg_/);
    expect(String(meta.user_message_id)).toMatch(/^msg_/);
    expect(String(meta.request_id)).toMatch(/^req_/);

    const joined = events
      .filter((item) => item.event === 'delta')
      .map((item) => String(item.data.text))
      .join('');
    const done = events[events.length - 1]!.data;
    expect(done.status).toBe('success');
    expect(done.message_id).toBe(meta.message_id);
    expect((done.message as Record<string, unknown>).content).toBe(joined);
    expect(joined.length).toBeGreaterThan(0);

    const stored = db.select().from(messages).all();
    expect(stored).toHaveLength(2);
    expect(stored.find((row) => row.senderType === 'assistant')?.status).toBe('success');
    expect(stored.find((row) => row.senderType === 'assistant')?.content).toBe(joined);
  });

  it('故障注入时以 error 事件结束且 AI 消息为 failed', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/chat', cookie, { message: '你好 [[mock:fail]]' });
    const events = parseSse(response.body);

    expect(events[0]?.event).toBe('meta');
    expect(events[events.length - 1]?.event).toBe('error');
    expect(events.some((item) => item.event === 'done')).toBe(false);
    expect(events[events.length - 1]?.data).toMatchObject({
      code: 'AI_SERVICE_ERROR',
      request_id: events[0]!.data.request_id,
    });
    expect(typeof events[events.length - 1]?.data.message).toBe('string');

    const assistant = db.select().from(messages).all().find((row) => row.senderType === 'assistant');
    expect(assistant?.status).toBe('failed');
  });

  it('流中途失败时保留已生成片段', async () => {
    const { cookie } = await registerUser('alice');
    const broken: AiProvider = {
      async generate() {
        throw new Error('not used');
      },
      async stream(_request, onEvent: AiStreamListener) {
        onEvent({ type: 'delta', text: '前半段已经' });
        onEvent({ type: 'delta', text: '生成的内容' });
        throw new Error('stream broken');
      },
    };
    const brokenApp = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({ AI_PROVIDER: 'mock', AI_MOCK_CHUNK_DELAY_MS: '0' }),
      aiProvider: broken,
    });

    const response = await brokenApp.inject({
      method: 'POST',
      url: '/api/persona/chat',
      headers: { cookie },
      payload: { message: '你好' },
    });
    const events = parseSse(response.body);

    expect(events.map((item) => item.event)).toEqual(['meta', 'delta', 'delta', 'error']);
    expect(events[events.length - 1]?.data.code).toBe('INTERNAL');

    const assistant = db.select().from(messages).all().find((row) => row.senderType === 'assistant');
    expect(assistant?.status).toBe('failed');
    expect(assistant?.content).toBe('前半段已经生成的内容');

    await brokenApp.close();
  });

  it('空输入返回 VALIDATION_ERROR 且不产生事件流', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/chat', cookie, { message: '' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/persona/correction', () => {
  async function seedConversation(cookie: string) {
    const sessionId = await createSession(cookie);
    const chat = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '我该怎么开始？',
    });
    return { sessionId, assistant: chat.json().data.assistant_message as Record<string, unknown> };
  }

  it('纠正生成新消息并关联原消息，原消息内容与状态不变', async () => {
    const { cookie } = await registerUser('alice');
    const { sessionId, assistant } = await seedConversation(cookie);

    const response = await post('/api/persona/correction', cookie, {
      session_id: sessionId,
      message_id: assistant.id,
      correction: '不对，我更喜欢直接一点',
    });

    expect(response.statusCode).toBe(200);
    const events = parseSse(response.body);
    expect(events[0]?.event).toBe('meta');
    expect(events[events.length - 1]?.event).toBe('done');

    const done = events[events.length - 1]!.data.message as Record<string, unknown>;
    expect(done.reply_to_message_id).toBe(assistant.id);
    expect(done.scene).toBe(AI_SCENE.PERSONA_CORRECTION);
    expect(String(done.content)).toContain('已采纳');

    const original = db.select().from(messages).where(eq(messages.id, String(assistant.id))).get();
    expect(original?.content).toBe(assistant.content);
    expect(original?.status).toBe('success');
    expect(db.select().from(messages).all()).toHaveLength(4);
  });

  it('纠正他人消息返回 FORBIDDEN，不存在的消息返回 NOT_FOUND', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const { assistant } = await seedConversation(alice.cookie);

    const forbidden = await post('/api/persona/correction', bob.cookie, {
      message_id: assistant.id,
      correction: '不对',
    });
    const notFound = await post('/api/persona/correction', alice.cookie, {
      message_id: 'msg_missing',
      correction: '不对',
    });

    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
    expect(db.select().from(messages).all()).toHaveLength(2);
  });

  it('空纠正与超长纠正返回 VALIDATION_ERROR', async () => {
    const { cookie } = await registerUser('alice');
    const { assistant } = await seedConversation(cookie);

    const blank = await post('/api/persona/correction', cookie, {
      message_id: assistant.id,
      correction: '  ',
    });
    const tooLong = await post('/api/persona/correction', cookie, {
      message_id: assistant.id,
      correction: 'x'.repeat(1001),
    });

    expect(blank.statusCode).toBe(400);
    expect(blank.json().error.code).toBe('VALIDATION_ERROR');
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /api/persona/messages/:id/regenerate', () => {
  it('重新生成新增消息并保留全部历史版本', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);
    const chat = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '我该怎么开始？',
    });
    const original = chat.json().data.assistant_message as Record<string, unknown>;

    const response = await post(`/api/persona/messages/${original.id}/regenerate`, cookie, {});
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(Object.keys(body.data)).toEqual(['assistant_message']);
    expect(body.data.assistant_message.reply_to_message_id).toBe(original.id);
    expect(body.data.assistant_message.status).toBe('success');
    expect(body.data.assistant_message.id).not.toBe(original.id);

    const stored = db.select().from(messages).all();
    expect(stored).toHaveLength(3);
    const kept = db.select().from(messages).where(eq(messages.id, String(original.id))).get();
    expect(kept?.content).toBe(original.content);
    expect(kept?.status).toBe('success');
  });

  it('失败的 AI 消息也可重新生成', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);
    let calls = 0;
    const flaky: AiProvider = {
      async generate(request) {
        calls += 1;
        if (calls === 1) {
          throw new AppError('AI_SERVICE_ERROR');
        }
        return {
          request_id: request.request_id,
          message_id: 'msg_algo',
          scene: request.scene,
          content: '重新生成后的回答',
          status: 'success',
          error: null,
        };
      },
      async stream() {
        throw new Error('not used');
      },
    };
    const flakyApp = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({ AI_PROVIDER: 'mock', AI_MOCK_CHUNK_DELAY_MS: '0' }),
      aiProvider: flaky,
    });

    const failedChat = await flakyApp.inject({
      method: 'POST',
      url: '/api/persona/chat/sync',
      headers: { cookie },
      payload: { session_id: sessionId, message: '我该怎么开始？' },
    });
    expect(failedChat.statusCode).toBe(502);
    const failed = db.select().from(messages).all().find((row) => row.senderType === 'assistant');
    expect(failed?.status).toBe('failed');

    const response = await flakyApp.inject({
      method: 'POST',
      url: `/api/persona/messages/${failed!.id}/regenerate`,
      headers: { cookie },
      payload: {},
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().data.assistant_message.status).toBe('success');
    expect(response.json().data.assistant_message.content).toBe('重新生成后的回答');
    expect(response.json().data.assistant_message.reply_to_message_id).toBe(failed!.id);
    expect(db.select().from(messages).all()).toHaveLength(3);

    await flakyApp.close();
  });

  it('带故障注入标记的消息失败后，重新生成剔除标记并成功', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const failedChat = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '你好 [[mock:fail]]',
    });
    expect(failedChat.statusCode).toBe(502);
    expect(failedChat.json().error.code).toBe('AI_SERVICE_ERROR');

    const failed = db.select().from(messages).all().find((row) => row.senderType === 'assistant');
    expect(failed?.status).toBe('failed');

    const response = await post(`/api/persona/messages/${failed!.id}/regenerate`, cookie, {});
    const assistant = response.json().data.assistant_message as Record<string, unknown>;

    expect(response.statusCode).toBe(201);
    expect(assistant.status).toBe('success');
    expect(assistant.id).not.toBe(failed!.id);
    expect(assistant.reply_to_message_id).toBe(failed!.id);
    expect(String(assistant.content).length).toBeGreaterThan(0);
    expect(String(assistant.content)).not.toContain('[[mock:');

    const stored = db.select().from(messages).all();
    expect(stored).toHaveLength(3);
    expect(stored.find((row) => row.id === failed!.id)?.status).toBe('failed');
    // 原始用户消息仍保留标记，首次生成的故障注入能力不受影响
    expect(stored.find((row) => row.senderType === 'user')?.content).toBe('你好 [[mock:fail]]');
  });

  it('纠正内容带故障注入标记时，重新生成同样剔除标记并成功', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);
    const chat = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '我该怎么开始？',
    });
    const original = chat.json().data.assistant_message as Record<string, unknown>;

    const failedCorrection = await post('/api/persona/correction', cookie, {
      session_id: sessionId,
      message_id: original.id,
      correction: '不对 [[mock:fail]]',
    });
    const events = parseSse(failedCorrection.body);
    expect(events[events.length - 1]?.data.code).toBe('AI_SERVICE_ERROR');

    const failed = db
      .select()
      .from(messages)
      .all()
      .find((row) => row.senderType === 'assistant' && row.scene === AI_SCENE.PERSONA_CORRECTION);
    expect(failed?.status).toBe('failed');

    const response = await post(`/api/persona/messages/${failed!.id}/regenerate`, cookie, {});
    const assistant = response.json().data.assistant_message as Record<string, unknown>;

    expect(response.statusCode).toBe(201);
    expect(assistant.scene).toBe(AI_SCENE.PERSONA_CORRECTION);
    expect(assistant.status).toBe('success');
    expect(assistant.reply_to_message_id).toBe(failed!.id);
    expect(String(assistant.content)).not.toContain('[[mock:');
    expect(db.select().from(messages).all()).toHaveLength(5);
  });

  it('剔除标记后内容为空时返回 VALIDATION_ERROR 且不新增消息', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const failedChat = await post('/api/persona/chat/sync', cookie, {
      session_id: sessionId,
      message: '[[mock:fail]]',
    });
    expect(failedChat.statusCode).toBe(502);
    const failed = db.select().from(messages).all().find((row) => row.senderType === 'assistant');

    const response = await post(`/api/persona/messages/${failed!.id}/regenerate`, cookie, {});

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    expect(db.select().from(messages).all()).toHaveLength(2);
  });

  it('重新生成他人消息返回 FORBIDDEN，不存在的消息返回 NOT_FOUND', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const sessionId = await createSession(alice.cookie);
    const chat = await post('/api/persona/chat/sync', alice.cookie, {
      session_id: sessionId,
      message: '你好',
    });
    const original = chat.json().data.assistant_message as Record<string, unknown>;

    const forbidden = await post(`/api/persona/messages/${original.id}/regenerate`, bob.cookie, {});
    const notFound = await post('/api/persona/messages/msg_missing/regenerate', alice.cookie, {});

    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
  });
});

describe('POST /api/persona/guide', () => {
  it('首次生成引导消息，再次调用不重复生成', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);

    const first = await post('/api/persona/guide', cookie, { session_id: sessionId });
    const second = await post('/api/persona/guide', cookie, { session_id: sessionId });

    expect(first.statusCode).toBe(200);
    expect(first.json().data.assistant_message).toMatchObject({
      sender_type: 'assistant',
      scene: AI_SCENE.PERSONA_GUIDE,
      status: 'success',
      conversation_id: sessionId,
    });
    expect(String(first.json().data.assistant_message.content).endsWith('？')).toBe(true);

    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ data: { assistant_message: null } });
    expect(db.select().from(messages).all()).toHaveLength(1);
  });

  it('会话已有 AI 消息时不重复生成', async () => {
    const { cookie } = await registerUser('alice');
    const sessionId = await createSession(cookie);
    await post('/api/persona/chat/sync', cookie, { session_id: sessionId, message: '你好' });

    const response = await post('/api/persona/guide', cookie, { session_id: sessionId });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { assistant_message: null } });
    expect(db.select().from(messages).all()).toHaveLength(2);
  });

  it('省略 session_id 时自动创建会话并生成引导', async () => {
    const { cookie } = await registerUser('alice');

    const response = await post('/api/persona/guide', cookie, {});

    expect(response.statusCode).toBe(200);
    expect(response.json().data.assistant_message.scene).toBe(AI_SCENE.PERSONA_GUIDE);
    expect(db.select().from(conversations).all()).toHaveLength(1);
  });

  it('他人会话返回 FORBIDDEN', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const sessionId = await createSession(alice.cookie);

    const response = await post('/api/persona/guide', bob.cookie, { session_id: sessionId });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });
});

describe('GET /api/questions/inbox/summary', () => {
  it('无待审核问题时返回 0', async () => {
    const { cookie } = await registerUser('alice');

    const response = await get('/api/questions/inbox/summary', cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { awaiting_review: 0 } });
  });

  it('只统计本人待审核问题', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    db.insert(questions)
      .values({
        id: newId('qst'),
        ownerUserId: alice.userId,
        askerUserId: bob.userId,
        content: '问题一',
        status: 'awaiting_review',
      })
      .run();
    db.insert(questions)
      .values({
        id: newId('qst'),
        ownerUserId: alice.userId,
        askerUserId: bob.userId,
        content: '问题二',
        status: 'published',
      })
      .run();
    db.insert(questions)
      .values({
        id: newId('qst'),
        ownerUserId: bob.userId,
        askerUserId: alice.userId,
        content: '问题三',
        status: 'awaiting_review',
      })
      .run();

    const mine = await get('/api/questions/inbox/summary', alice.cookie);
    const other = await get('/api/questions/inbox/summary', bob.cookie);

    expect(mine.json().data.awaiting_review).toBe(1);
    expect(other.json().data.awaiting_review).toBe(1);
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/questions/inbox/summary' });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('限流', () => {
  it('chat 超过阈值返回 RATE_LIMITED', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({
        AI_PROVIDER: 'mock',
        AI_MOCK_CHUNK_DELAY_MS: '0',
        RATE_LIMIT_CHAT_MAX: '1',
        RATE_LIMIT_CHAT_WINDOW_MS: '60000',
      }),
    });
    const code = seedInvite(db);
    const registered = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', password: 'password1', invite_code: code },
    });
    const cookie = sessionCookie(registered);

    const first = await limited.inject({
      method: 'POST',
      url: '/api/persona/chat/sync',
      headers: { cookie },
      payload: { message: '你好' },
    });
    const second = await limited.inject({
      method: 'POST',
      url: '/api/persona/chat/sync',
      headers: { cookie },
      payload: { message: '你好' },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe('RATE_LIMITED');

    await limited.close();
  });

  it('chat、correction、regenerate、guide 阈值相互独立', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({
        AI_PROVIDER: 'mock',
        AI_MOCK_CHUNK_DELAY_MS: '0',
        RATE_LIMIT_CHAT_MAX: '1',
        RATE_LIMIT_CHAT_WINDOW_MS: '60000',
        RATE_LIMIT_CORRECTION_MAX: '5',
        RATE_LIMIT_CORRECTION_WINDOW_MS: '60000',
        RATE_LIMIT_REGENERATE_MAX: '5',
        RATE_LIMIT_REGENERATE_WINDOW_MS: '60000',
        RATE_LIMIT_GUIDE_MAX: '5',
        RATE_LIMIT_GUIDE_WINDOW_MS: '60000',
      }),
    });
    const code = seedInvite(db);
    const registered = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', password: 'password1', invite_code: code },
    });
    const cookie = sessionCookie(registered);

    const guide = await limited.inject({
      method: 'POST',
      url: '/api/persona/guide',
      headers: { cookie },
      payload: {},
    });
    const chat = await limited.inject({
      method: 'POST',
      url: '/api/persona/chat/sync',
      headers: { cookie },
      payload: { message: '你好' },
    });
    const chatBlocked = await limited.inject({
      method: 'POST',
      url: '/api/persona/chat/sync',
      headers: { cookie },
      payload: { message: '你好' },
    });
    const assistantId = guide.json().data.assistant_message.id;
    const correction = await limited.inject({
      method: 'POST',
      url: '/api/persona/correction',
      headers: { cookie },
      payload: { message_id: assistantId, correction: '不对' },
    });
    const regenerate = await limited.inject({
      method: 'POST',
      url: `/api/persona/messages/${assistantId}/regenerate`,
      headers: { cookie },
      payload: {},
    });

    expect(guide.statusCode).toBe(200);
    expect(chat.statusCode).toBe(200);
    expect(chatBlocked.statusCode).toBe(429);
    expect(correction.statusCode).toBe(200);
    expect(regenerate.statusCode).toBe(201);

    await limited.close();
  });
});
