import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import { type AnswerStatus, type QuestionStatus, answers, questions } from '../src/db/schema.js';
import { newId } from '../src/lib/ids.js';
import {
  type RegisteredUser,
  type TempDatabase,
  createTempDatabase,
  registerUser,
  seedInvite,
  sessionCookie,
  testConfig,
} from './helpers.js';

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

function post(url: string, cookie: string, payload?: Record<string, unknown>, headers: Record<string, string> = {}) {
  return app.inject({ method: 'POST', url, headers: { cookie, ...headers }, payload });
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
  createdAt?: Date;
}

function seedQuestion(options: SeedQuestionOptions): string {
  const id = newId('qst');
  const now = options.createdAt ?? new Date();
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

describe('POST /api/questions', () => {
  it('未登录返回 AUTH_REQUIRED 且不创建问题', async () => {
    await registerUser(app, db, 'owner');

    const response = await app.inject({
      method: 'POST',
      url: '/api/questions',
      payload: { owner_username: 'owner', content: '你好' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
    expect(db.select().from(questions).all()).toHaveLength(0);
  });

  it('目标用户不存在返回 404 且不创建问题', async () => {
    const asker = await registerUser(app, db, 'asker');

    const response = await post('/api/questions', asker.cookie, {
      owner_username: 'nobody',
      content: '你好',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
    expect(db.select().from(questions).all()).toHaveLength(0);
  });

  it('实名提问返回 201 并记录提问者 ID', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const response = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '  你平时怎么学习？  ',
    });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['question']);
    expect(Object.keys(body.data.question).sort()).toEqual([
      'content',
      'created_at',
      'id',
      'is_anonymous',
      'owner_username',
      'status',
    ]);
    expect(body.data.question).toMatchObject({
      owner_username: 'owner',
      content: '你平时怎么学习？',
      is_anonymous: false,
      status: 'pending',
    });
    expect(Number.isNaN(Date.parse(body.data.question.created_at))).toBe(false);

    const stored = db.select().from(questions).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      isAnonymous: false,
      content: '你平时怎么学习？',
    });
  });

  it('匿名提问保留账号关联但不暴露身份', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'carol');

    const response = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '匿名问题',
      is_anonymous: true,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().data.question.is_anonymous).toBe(true);

    const stored = db.select().from(questions).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      isAnonymous: true,
    });

    await app.jobQueue.onIdle();
    const inbox = await get('/api/questions/inbox', owner.cookie);
    expect(inbox.json().data.questions[0].asker).toBeNull();
    expect(inbox.body).not.toContain(asker.username);
    expect(inbox.body).not.toContain(asker.userId);
  });

  it('内容为空、纯空白或超长返回 VALIDATION_ERROR 且不落库', async () => {
    const asker = await registerUser(app, db, 'asker');
    await registerUser(app, db, 'owner');

    const payloads = [
      { owner_username: 'owner', content: '' },
      { owner_username: 'owner', content: '    ' },
      { owner_username: 'owner', content: 'x'.repeat(501) },
      { owner_username: '', content: '你好' },
    ];

    for (const payload of payloads) {
      const response = await post('/api/questions', asker.cookie, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }
    expect(db.select().from(questions).all()).toHaveLength(0);

    const boundary = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: 'x'.repeat(500),
    });
    expect(boundary.statusCode).toBe(201);
  });

  it('同一幂等键重复提交返回同一条问题且库中只有一条', async () => {
    const asker = await registerUser(app, db, 'asker');
    await registerUser(app, db, 'owner');

    const first = await post(
      '/api/questions',
      asker.cookie,
      { owner_username: 'owner', content: '重复提交的问题' },
      { 'idempotency-key': 'key-1' },
    );
    const second = await post(
      '/api/questions',
      asker.cookie,
      { owner_username: 'owner', content: '重复提交的问题' },
      { 'idempotency-key': 'key-1' },
    );

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().data.question.id).toBe(first.json().data.question.id);

    const stored = db.select().from(questions).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.idempotencyKey).toBe(`${asker.userId}:key-1`);
  });

  it('不同提问者使用同一个幂等键互不影响', async () => {
    const alice = await registerUser(app, db, 'alice');
    const bob = await registerUser(app, db, 'bob');
    await registerUser(app, db, 'owner');

    const first = await post(
      '/api/questions',
      alice.cookie,
      { owner_username: 'owner', content: 'Alice 的问题' },
      { 'idempotency-key': 'shared-key' },
    );
    const second = await post(
      '/api/questions',
      bob.cookie,
      { owner_username: 'owner', content: 'Bob 的问题' },
      { 'idempotency-key': 'shared-key' },
    );

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.question.id).not.toBe(first.json().data.question.id);

    const stored = db.select().from(questions).all();
    expect(stored).toHaveLength(2);
    expect(stored.map((row) => row.idempotencyKey).sort()).toEqual(
      [`${alice.userId}:shared-key`, `${bob.userId}:shared-key`].sort(),
    );
  });

  it('未提供幂等键时按提问者、目标、内容与 60 秒窗口兜底去重', async () => {
    const asker = await registerUser(app, db, 'asker');
    const other = await registerUser(app, db, 'other');
    await registerUser(app, db, 'owner');

    const first = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '同样的问题',
    });
    const repeated = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '同样的问题',
    });
    const differentContent = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '另一个问题',
    });
    const differentAsker = await post('/api/questions', other.cookie, {
      owner_username: 'owner',
      content: '同样的问题',
    });

    expect(first.statusCode).toBe(201);
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().data.question.id).toBe(first.json().data.question.id);
    expect(differentContent.statusCode).toBe(201);
    expect(differentAsker.statusCode).toBe(201);
    expect(db.select().from(questions).all()).toHaveLength(3);

    // 超出 60 秒窗口后允许再次提交
    const stale = db.select().from(questions).all().find((row) => row.id === first.json().data.question.id);
    expect(stale).toBeDefined();
    db.update(questions)
      .set({ createdAt: new Date(Date.now() - 120_000) })
      .where(eq(questions.id, stale!.id))
      .run();

    const afterWindow = await post('/api/questions', asker.cookie, {
      owner_username: 'owner',
      content: '同样的问题',
    });
    expect(afterWindow.statusCode).toBe(201);
    expect(db.select().from(questions).all()).toHaveLength(4);
  });

  it('超过提问限流阈值返回 RATE_LIMITED', async () => {
    const limited = await buildApp({
      connection: temp.connection,
      logger: false,
      config: testConfig({
        AI_PROVIDER: 'mock',
        AI_MOCK_CHUNK_DELAY_MS: '0',
        RATE_LIMIT_QUESTION_MAX: '2',
        RATE_LIMIT_QUESTION_WINDOW_MS: '60000',
      }),
    });
    const code = seedInvite(db);
    const registered = await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'asker', password: 'password1', invite_code: code },
    });
    const cookie = sessionCookie(registered);
    const ownerCode = seedInvite(db);
    await limited.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'owner', password: 'password1', invite_code: ownerCode },
    });

    const first = await limited.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie },
      payload: { owner_username: 'owner', content: '问题一' },
    });
    const second = await limited.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie },
      payload: { owner_username: 'owner', content: '问题二' },
    });
    const third = await limited.inject({
      method: 'POST',
      url: '/api/questions',
      headers: { cookie },
      payload: { owner_username: 'owner', content: '问题三' },
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('RATE_LIMITED');

    await limited.close();
  });
});

describe('GET /api/questions/inbox', () => {
  it('只返回本人收到的问题并按创建时间倒序', async () => {
    const alice = await registerUser(app, db, 'alice');
    const bob = await registerUser(app, db, 'bob');
    const base = Date.now();

    const older = seedQuestion({
      ownerUserId: alice.userId,
      askerUserId: bob.userId,
      content: '较早的问题',
      createdAt: new Date(base - 10_000),
    });
    const newer = seedQuestion({
      ownerUserId: alice.userId,
      askerUserId: bob.userId,
      content: '较新的问题',
      createdAt: new Date(base),
    });
    seedQuestion({
      ownerUserId: bob.userId,
      askerUserId: alice.userId,
      content: '发给 Bob 的问题',
      createdAt: new Date(base),
    });

    const response = await get('/api/questions/inbox', alice.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['awaiting_review', 'questions']);
    expect(body.data.questions.map((item: { id: string }) => item.id)).toEqual([newer, older]);
  });

  it('匿名问题 asker 为 null，实名问题返回 asker 摘要', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '匿名问题',
      isAnonymous: true,
      createdAt: new Date(Date.now() - 1000),
    });
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '实名问题',
      isAnonymous: false,
      createdAt: new Date(),
    });

    const response = await get('/api/questions/inbox', owner.cookie);
    const items = response.json().data.questions as Array<Record<string, unknown>>;

    expect(response.statusCode).toBe(200);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ content: '实名问题', is_anonymous: false });
    expect(items[0]?.asker).toEqual({ username: 'asker', nickname: 'asker', avatar: null });
    expect(Object.keys(items[0]?.asker as object).sort()).toEqual(['avatar', 'nickname', 'username']);
    expect(items[1]).toMatchObject({ content: '匿名问题', is_anonymous: true, asker: null });
    expect(response.body).not.toContain(asker.userId);
  });

  it('问题对象字段与契约一致并带回答摘要', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const withAnswer = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '有回答的问题',
      status: 'awaiting_review',
      createdAt: new Date(Date.now() - 1000),
    });
    const answerId = seedAnswer({
      questionId: withAnswer,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      aiContent: 'AI 回答',
    });
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '无回答的问题',
      createdAt: new Date(),
    });

    const response = await get('/api/questions/inbox', owner.cookie);
    const items = response.json().data.questions as Array<Record<string, unknown>>;

    expect(response.statusCode).toBe(200);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual([
        'answer',
        'asker',
        'content',
        'created_at',
        'id',
        'is_anonymous',
        'status',
      ]);
    }
    expect(items[0]?.answer).toBeNull();
    expect(items[1]?.answer).toEqual({ id: answerId, status: 'awaiting_review' });
  });

  it('awaiting_review 计数与 inbox/summary 口径一致', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    for (const status of ['awaiting_review', 'awaiting_review', 'published', 'failed'] as const) {
      seedQuestion({
        ownerUserId: owner.userId,
        askerUserId: asker.userId,
        content: `问题 ${status}`,
        status,
      });
    }
    seedQuestion({
      ownerUserId: asker.userId,
      askerUserId: owner.userId,
      content: '他人待审核问题',
      status: 'awaiting_review',
    });

    const inbox = await get('/api/questions/inbox', owner.cookie);
    const summary = await get('/api/questions/inbox/summary', owner.cookie);

    expect(inbox.json().data.awaiting_review).toBe(2);
    expect(summary.json().data.awaiting_review).toBe(2);
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/questions/inbox' });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('GET /api/questions/:id', () => {
  it('箱主可见，匿名问题 asker 为 null', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '匿名问题',
      isAnonymous: true,
    });

    const response = await get(`/api/questions/${questionId}`, owner.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['answer', 'question']);
    expect(body.data.question).toMatchObject({
      id: questionId,
      content: '匿名问题',
      is_anonymous: true,
      asker: null,
      status: 'pending',
      answer: null,
    });
    expect(body.data.answer).toBeNull();
  });

  it('提问者本人查看时返回自身信息', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '匿名问题',
      isAnonymous: true,
    });

    const response = await get(`/api/questions/${questionId}`, asker.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.question.asker).toEqual({
      username: 'asker',
      nickname: 'asker',
      avatar: null,
    });
  });

  it('带回答时返回完整回答对象', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '有回答的问题',
      status: 'awaiting_review',
    });
    const answerId = seedAnswer({
      questionId,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      aiContent: 'AI 回答',
    });

    const response = await get(`/api/questions/${questionId}`, owner.cookie);
    const answer = response.json().data.answer as Record<string, unknown>;

    expect(response.statusCode).toBe(200);
    expect(Object.keys(answer).sort()).toEqual([
      'ai_content',
      'created_at',
      'final_content',
      'id',
      'owner_user_id',
      'published_at',
      'question_id',
      'status',
      'updated_at',
    ]);
    expect(answer).toMatchObject({
      id: answerId,
      question_id: questionId,
      owner_user_id: owner.userId,
      ai_content: 'AI 回答',
      final_content: null,
      status: 'awaiting_review',
      published_at: null,
    });
  });

  it('其他登录用户返回 FORBIDDEN，不存在的问题返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const stranger = await registerUser(app, db, 'stranger');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
    });

    const forbidden = await get(`/api/questions/${questionId}`, stranger.cookie);
    const notFound = await get('/api/questions/qst_missing', owner.cookie);

    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('FORBIDDEN');
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/questions/qst_any' });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('GET /api/questions/:id/answer', () => {
  it('箱主可获取回答', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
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
      aiContent: 'AI 回答',
    });

    const response = await get(`/api/questions/${questionId}/answer`, owner.cookie);

    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json().data)).toEqual(['answer']);
    expect(response.json().data.answer).toMatchObject({
      id: answerId,
      question_id: questionId,
      owner_user_id: owner.userId,
      ai_content: 'AI 回答',
      status: 'awaiting_review',
    });
  });

  it('提问者与其他用户均返回 FORBIDDEN', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const stranger = await registerUser(app, db, 'stranger');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
      status: 'awaiting_review',
    });
    seedAnswer({
      questionId,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      aiContent: 'AI 回答',
    });

    const byAsker = await get(`/api/questions/${questionId}/answer`, asker.cookie);
    const byStranger = await get(`/api/questions/${questionId}/answer`, stranger.cookie);

    expect(byAsker.statusCode).toBe(403);
    expect(byAsker.json().error.code).toBe('FORBIDDEN');
    expect(byStranger.statusCode).toBe(403);
  });

  it('问题不存在或还没有回答记录返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题',
    });

    const noAnswer = await get(`/api/questions/${questionId}/answer`, owner.cookie);
    const noQuestion = await get('/api/questions/qst_missing/answer', owner.cookie);

    expect(noAnswer.statusCode).toBe(404);
    expect(noAnswer.json().error.code).toBe('NOT_FOUND');
    expect(noQuestion.statusCode).toBe(404);
    expect(noQuestion.json().error.code).toBe('NOT_FOUND');
  });
});
