import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiProvider } from '../src/ai/provider.js';
import { AI_SCENE, type AiRequest } from '../src/ai/types.js';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import {
  type AnswerStatus,
  type QuestionStatus,
  answers,
  conversations,
  messages,
  questions,
} from '../src/db/schema.js';
import { generateAnswer } from '../src/jobs/generate-answer.js';
import { recoverPendingQuestions } from '../src/jobs/recover.js';
import { AppError } from '../src/lib/errors.js';
import { newId } from '../src/lib/ids.js';
import { type TempDatabase, createTempDatabase, registerUser, testConfig } from './helpers.js';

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

interface RecordingProvider {
  provider: AiProvider;
  requests: AiRequest[];
}

/** 记录收到的 A4 请求并返回固定内容，便于断言请求组装 */
function createRecordingProvider(content = '生成的回答内容'): RecordingProvider {
  const requests: AiRequest[] = [];
  const provider: AiProvider = {
    async generate(request) {
      requests.push(request);
      return {
        request_id: request.request_id,
        message_id: 'msg_algo',
        scene: request.scene,
        content,
        status: 'success',
        error: null,
      };
    },
    async stream() {
      throw new Error('not used');
    },
  };
  return { provider, requests };
}

/** 第一次失败、之后成功的算法实现，用于验证失败重试 */
function createFlakyProvider(): RecordingProvider {
  const requests: AiRequest[] = [];
  let calls = 0;
  const provider: AiProvider = {
    async generate(request) {
      requests.push(request);
      calls += 1;
      if (calls === 1) {
        throw new AppError('AI_SERVICE_ERROR');
      }
      return {
        request_id: request.request_id,
        message_id: 'msg_algo',
        scene: request.scene,
        content: '重试后的回答',
        status: 'success',
        error: null,
      };
    },
    async stream() {
      throw new Error('not used');
    },
  };
  return { provider, requests };
}

async function buildAppWithProvider(provider: AiProvider): Promise<FastifyInstance> {
  return buildApp({
    connection: temp.connection,
    logger: false,
    config: testConfig({ AI_PROVIDER: 'mock', AI_MOCK_CHUNK_DELAY_MS: '0' }),
    aiProvider: provider,
  });
}

function post(url: string, cookie: string, payload?: Record<string, unknown>) {
  return app.inject({ method: 'POST', url, headers: { cookie }, payload });
}

function get(url: string, cookie: string) {
  return app.inject({ method: 'GET', url, headers: { cookie } });
}

interface SeedQuestionOptions {
  ownerUserId: string;
  askerUserId: string;
  content: string;
  isAnonymous?: boolean;
  status?: QuestionStatus;
}

function seedQuestion(options: SeedQuestionOptions): string {
  const id = newId('qst');
  const now = new Date();
  db.insert(questions)
    .values({
      id,
      ownerUserId: options.ownerUserId,
      askerUserId: options.askerUserId,
      content: options.content,
      isAnonymous: options.isAnonymous ?? false,
      status: options.status ?? 'pending',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

function seedAnswer(options: {
  questionId: string;
  ownerUserId: string;
  status: AnswerStatus;
  aiContent?: string | null;
  finalContent?: string | null;
  publishedAt?: Date | null;
}): string {
  const id = newId('ans');
  const now = new Date();
  db.insert(answers)
    .values({
      id,
      questionId: options.questionId,
      ownerUserId: options.ownerUserId,
      aiContent: options.aiContent ?? null,
      finalContent: options.finalContent ?? null,
      status: options.status,
      publishedAt: options.publishedAt ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

function seedConversation(
  ownerUserId: string,
  items: Array<{ senderType: 'user' | 'assistant'; content: string }>,
): string {
  const conversationId = newId('conv');
  const now = new Date();
  db.insert(conversations)
    .values({ id: conversationId, ownerUserId, createdAt: now, updatedAt: now })
    .run();
  items.forEach((item, index) => {
    db.insert(messages)
      .values({
        id: newId('msg'),
        conversationId,
        senderType: item.senderType,
        content: item.content,
        scene: 'persona_chat',
        status: 'success',
        createdAt: new Date(now.getTime() + index),
      })
      .run();
  });
  return conversationId;
}

describe('异步生成（A4）', () => {
  it('提交问题后生成成功：问题与回答均为 awaiting_review 且 ai_content 落库', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const response = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '你平时怎么学习？',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().data.question.status).toBe('pending');

    await app.jobQueue.onIdle();

    const question = db.select().from(questions).get();
    const answer = db.select().from(answers).get();

    expect(question?.status).toBe('awaiting_review');
    expect(answer).toMatchObject({
      questionId: question?.id,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      finalContent: null,
      publishedAt: null,
    });
    expect(String(answer?.aiContent ?? '').length).toBeGreaterThan(0);
  });

  it('生成结果不会出现在公开接口中', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '你平时怎么学习？',
    });
    await app.jobQueue.onIdle();

    const publicAnswers = await app.inject({ method: 'GET', url: '/api/public/users/owner/answers' });

    expect(publicAnswers.statusCode).toBe(200);
    expect(publicAnswers.json().data).toEqual({ answers: [], page: 1, page_size: 10, total: 0 });
    expect(db.select().from(answers).get()?.status).toBe('awaiting_review');
    expect(owner.userId.length).toBeGreaterThan(0);
  });

  it('A4 请求的 owner_user_id 恒为箱主且不传 asker_user_id', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');

    const created = await customApp.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie: asker.cookie },
      payload: { owner_username: 'owner', content: '匿名问题', is_anonymous: true },
    });
    await customApp.jobQueue.onIdle();

    expect(created.statusCode).toBe(201);
    expect(requests).toHaveLength(1);
    const request = requests[0] as AiRequest & { asker_user_id?: string; question_id?: string; message?: string; is_anonymous?: boolean };
    expect(request.scene).toBe(AI_SCENE.INBOX_QUESTION);
    expect(request.owner_user_id).toBe(owner.userId);
    expect(request.owner_user_id).not.toBe(asker.userId);
    expect(request.asker_user_id).toBeUndefined();
    expect(request.question_id).toBe(created.json().data.question.id);
    expect(request.message).toBe('匿名问题');
    expect(request.is_anonymous).toBe(true);
    expect(String(request.request_id)).toMatch(/^req_/);

    await customApp.close();
  });

  it('上下文取箱主最近一条会话的最近 20 条消息，没有会话时为空数组', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');

    // 较早的会话不应被采用
    seedConversation(owner.userId, [{ senderType: 'user', content: '旧会话内容' }]);
    const latestItems = Array.from({ length: 25 }, (_, index) => ({
      senderType: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `消息 ${index}`,
    }));
    seedConversation(owner.userId, latestItems);

    await customApp.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie: asker.cookie },
      payload: { owner_username: 'owner', content: '问题一' },
    });
    await customApp.jobQueue.onIdle();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.context).toHaveLength(20);
    expect(requests[0]?.context[0]).toEqual({ role: 'assistant', content: '消息 5' });
    expect(requests[0]?.context[19]).toEqual({ role: 'user', content: '消息 24' });

    const other = await registerUser(customApp, db, 'other_owner');
    await customApp.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie: asker.cookie },
      payload: { owner_username: 'other_owner', content: '问题二' },
    });
    await customApp.jobQueue.onIdle();

    expect(requests).toHaveLength(2);
    expect(requests[1]?.context).toEqual([]);
    expect(other.username).toBe('other_owner');

    await customApp.close();
  });

  it('生成失败时问题保留、状态为 failed 且无残留回答行', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const response = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '你好 [[mock:fail]]',
    });
    expect(response.statusCode).toBe(201);

    await app.jobQueue.onIdle();

    const question = db.select().from(questions).get();
    expect(question?.status).toBe('failed');
    expect(question?.content).toBe('你好 [[mock:fail]]');
    expect(db.select().from(answers).all()).toHaveLength(0);
    expect(owner.userId.length).toBeGreaterThan(0);
  });

  it('生成超时同样标记为 failed 并清理中间态', async () => {
    await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '你好 [[mock:timeout]]',
    });
    await app.jobQueue.onIdle();

    expect(db.select().from(questions).get()?.status).toBe('failed');
    expect(db.select().from(answers).all()).toHaveLength(0);
  });

  it('重复入队时条件更新抢占失败，任务直接退出不重复调用算法', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
      status: 'pending',
    });

    const deps = { db, provider };
    await Promise.all([generateAnswer(deps, questionId), generateAnswer(deps, questionId)]);

    expect(requests).toHaveLength(1);
    expect(db.select().from(questions).get()?.status).toBe('awaiting_review');
    expect(db.select().from(answers).all()).toHaveLength(1);

    await customApp.close();
  });

  it('不可抢占的状态不会执行生成', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');

    for (const status of ['published', 'rejected', 'deleted', 'generating'] as const) {
      const questionId = seedQuestion({
        ownerUserId: owner.userId,
        askerUserId: asker.userId,
        content: `问题 ${status}`,
        status,
      });
      await generateAnswer({ db, provider }, questionId);
    }

    expect(requests).toHaveLength(0);
    expect(db.select().from(answers).all()).toHaveLength(0);

    await customApp.close();
  });
});

describe('POST /api/questions/:id/answer/regenerate', () => {
  it('生成失败后重新生成成功并回到 awaiting_review', async () => {
    const { provider, requests } = createFlakyProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');

    const created = await customApp.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie: asker.cookie },
      payload: { owner_username: 'owner', content: '你平时怎么学习？' },
    });
    await customApp.jobQueue.onIdle();

    const questionId = created.json().data.question.id as string;
    expect(db.select().from(questions).get()?.status).toBe('failed');
    expect(db.select().from(answers).all()).toHaveLength(0);

    const response = await customApp.inject({
      method: 'POST',
      url: `/api/questions/${questionId}/answer/regenerate`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    const body = response.json();

    expect(response.statusCode).toBe(202);
    expect(Object.keys(body.data)).toEqual(['question']);
    expect(body.data.question).toMatchObject({ id: questionId, status: 'failed', answer: null });
    await customApp.jobQueue.onIdle();

    expect(requests).toHaveLength(2);
    expect(db.select().from(questions).get()?.status).toBe('awaiting_review');
    const answer = db.select().from(answers).get();
    expect(answer).toMatchObject({ status: 'awaiting_review', aiContent: '重试后的回答', finalContent: null });
    expect(answer?.publishedAt).toBeNull();

    await customApp.close();
  });

  it('带故障注入标记的问题：首次生成失败，重新生成剔除标记后成功', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const created = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '你好 [[mock:fail]]',
    });
    expect(created.statusCode).toBe(201);
    await app.jobQueue.onIdle();

    const questionId = created.json().data.question.id as string;
    expect(db.select().from(questions).get()?.status).toBe('failed');
    expect(db.select().from(answers).all()).toHaveLength(0);

    const response = await post(`/api/questions/${questionId}/answer/regenerate`, owner.cookie, {});
    expect(response.statusCode).toBe(202);
    await app.jobQueue.onIdle();

    expect(db.select().from(questions).get()?.status).toBe('awaiting_review');
    const answer = db.select().from(answers).get();
    expect(answer?.status).toBe('awaiting_review');
    expect(String(answer?.aiContent ?? '').length).toBeGreaterThan(0);
    expect(String(answer?.aiContent ?? '')).not.toContain('[[mock:');
  });

  it('重试剔除标记后内容为空：不调用算法，按失败处理', async () => {
    const { provider, requests } = createRecordingProvider();
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '[[mock:fail]]',
      status: 'failed',
    });
    const logs: string[] = [];

    await generateAnswer(
      {
        db,
        provider,
        logError: (_payload, message) => {
          logs.push(message);
        },
      },
      questionId,
    );

    expect(requests).toHaveLength(0);
    expect(db.select().from(questions).get()?.status).toBe('failed');
    expect(db.select().from(answers).all()).toHaveLength(0);
    expect(logs).toEqual(['提问箱回答生成失败']);
  });

  it('待审核状态下重新生成仍为 awaiting_review 且不修改最终内容', async () => {
    const { provider } = createRecordingProvider('重新生成的回答');
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
      status: 'awaiting_review',
    });
    const answerId = seedAnswer({
      questionId,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      aiContent: '原始 AI 回答',
      finalContent: '箱主已编辑的内容',
    });

    const response = await customApp.inject({
      method: 'POST',
      url: `/api/questions/${questionId}/answer/regenerate`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    expect(response.statusCode).toBe(202);
    expect(response.json().data.question.status).toBe('awaiting_review');

    await customApp.jobQueue.onIdle();

    const answer = db.select().from(answers).where(eq(answers.id, answerId)).get();
    expect(answer).toMatchObject({
      status: 'awaiting_review',
      aiContent: '重新生成的回答',
      finalContent: '箱主已编辑的内容',
      publishedAt: null,
    });
    expect(db.select().from(answers).all()).toHaveLength(1);
    expect(db.select().from(questions).get()?.status).toBe('awaiting_review');

    await customApp.close();
  });

  it('已发布、已拒绝、已删除状态返回 CONFLICT 且不改变已发布内容', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const publishedAt = new Date();

    const publishedQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已发布问题',
      status: 'published',
    });
    const publishedAnswer = seedAnswer({
      questionId: publishedQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      aiContent: 'AI 原文',
      finalContent: '已发布内容',
      publishedAt,
    });

    const rejectedQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已拒绝问题',
      status: 'rejected',
    });
    seedAnswer({
      questionId: rejectedQuestion,
      ownerUserId: owner.userId,
      status: 'rejected',
      finalContent: '被拒绝的内容',
    });

    const deletedQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已删除问题',
      status: 'deleted',
    });
    seedAnswer({
      questionId: deletedQuestion,
      ownerUserId: owner.userId,
      status: 'deleted',
      finalContent: '已删除的内容',
    });

    for (const questionId of [publishedQuestion, rejectedQuestion, deletedQuestion]) {
      const response = await post(`/api/questions/${questionId}/answer/regenerate`, owner.cookie, {});
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('CONFLICT');
    }

    await app.jobQueue.onIdle();

    const answer = db.select().from(answers).where(eq(answers.id, publishedAnswer)).get();
    expect(answer).toMatchObject({
      status: 'published',
      aiContent: 'AI 原文',
      finalContent: '已发布内容',
    });
    expect(answer?.publishedAt?.getTime()).toBe(publishedAt.getTime());
  });

  it('非箱主返回 FORBIDDEN，不存在的问题返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
      status: 'failed',
    });

    const forbidden = await post(`/api/questions/${questionId}/answer/regenerate`, asker.cookie, {});
    const notFound = await post('/api/questions/qst_missing/answer/regenerate', owner.cookie, {});

    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/questions/qst_any/answer/regenerate',
      payload: {},
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('启动恢复', () => {
  it('pending 与中断的 generating 记录被重新入队并跑完', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');

    const pendingId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '待生成问题',
      status: 'pending',
    });
    const interruptedId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '中断问题',
      status: 'generating',
    });
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已完成问题',
      status: 'awaiting_review',
    });

    const recovered = recoverPendingQuestions(db, customApp.jobQueue);
    expect(recovered).toBe(2);

    await customApp.jobQueue.onIdle();

    expect(requests.map((request) => (request as { question_id?: string }).question_id).sort()).toEqual(
      [pendingId, interruptedId].sort(),
    );
    const rows = db.select().from(questions).all();
    expect(rows.every((row) => row.status === 'awaiting_review')).toBe(true);
    expect(db.select().from(answers).all()).toHaveLength(2);

    await customApp.close();
  });

  it('没有待恢复记录时不入队任何任务', async () => {
    const { provider, requests } = createRecordingProvider();
    const customApp = await buildAppWithProvider(provider);
    const owner = await registerUser(customApp, db, 'owner');
    const asker = await registerUser(customApp, db, 'asker');
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已完成问题',
      status: 'published',
    });

    expect(recoverPendingQuestions(db, customApp.jobQueue)).toBe(0);
    await customApp.jobQueue.onIdle();

    expect(requests).toHaveLength(0);

    await customApp.close();
  });
});
