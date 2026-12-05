import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import {
  type AnswerStatus,
  type QuestionStatus,
  answers,
  operationLogs,
  questions,
} from '../src/db/schema.js';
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

function post(url: string, cookie: string, payload?: Record<string, unknown>) {
  return app.inject({ method: 'POST', url, headers: { cookie }, payload });
}

function patch(url: string, cookie: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url, headers: { cookie }, payload });
}

function get(url: string, cookie?: string) {
  return app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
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
      status: options.status ?? 'awaiting_review',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

interface SeedAnswerOptions {
  questionId: string;
  ownerUserId: string;
  status?: AnswerStatus;
  aiContent?: string | null;
  finalContent?: string | null;
  publishedAt?: Date | null;
  updatedAt?: Date;
}

function seedAnswer(options: SeedAnswerOptions): string {
  const id = newId('ans');
  const now = new Date();
  db.insert(answers)
    .values({
      id,
      questionId: options.questionId,
      ownerUserId: options.ownerUserId,
      aiContent: options.aiContent ?? null,
      finalContent: options.finalContent ?? null,
      status: options.status ?? 'awaiting_review',
      publishedAt: options.publishedAt ?? null,
      createdAt: now,
      updatedAt: options.updatedAt ?? now,
    })
    .run();
  return id;
}

function readAnswer(id: string) {
  const row = db.select().from(answers).where(eq(answers.id, id)).get();
  if (!row) throw new Error(`回答 ${id} 不存在`);
  return row;
}

function readQuestion(id: string) {
  const row = db.select().from(questions).where(eq(questions.id, id)).get();
  if (!row) throw new Error(`问题 ${id} 不存在`);
  return row;
}

function readLogs() {
  return db.select().from(operationLogs).all();
}

/** 待审核问题 + 待审核回答的常用夹具 */
function seedPending(ownerUserId: string, askerUserId: string, content = '问题') {
  const questionId = seedQuestion({
    ownerUserId,
    askerUserId,
    content,
    status: 'awaiting_review',
  });
  const answerId = seedAnswer({
    questionId,
    ownerUserId,
    status: 'awaiting_review',
    aiContent: 'AI 原文',
  });
  return { questionId, answerId };
}

async function publicAnswers(username: string) {
  const response = await get(`/api/public/users/${username}/answers`);
  return response.json().data.answers as Array<{ id: string; content: string; published_at: string }>;
}

const ANSWER_KEYS = [
  'ai_content',
  'created_at',
  'final_content',
  'id',
  'owner_user_id',
  'published_at',
  'question_id',
  'status',
  'updated_at',
];

describe('POST /api/questions/:id/answer/publish', () => {
  it('直接发布成功：回答与问题置为 published，final_content 回填 ai_content，公开列表可见', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId, '你平时怎么学习？');

    const before = Date.now();
    const response = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['answer']);
    expect(Object.keys(body.data.answer).sort()).toEqual(ANSWER_KEYS);
    expect(body.data.answer).toMatchObject({
      id: answerId,
      question_id: questionId,
      owner_user_id: owner.userId,
      ai_content: 'AI 原文',
      final_content: 'AI 原文',
      status: 'published',
      published_at: expect.any(String),
    });

    const publishedAt = Date.parse(body.data.answer.published_at);
    expect(Number.isNaN(publishedAt)).toBe(false);
    expect(publishedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(body.data.answer.updated_at)).toBeGreaterThanOrEqual(publishedAt - 1000);

    expect(readAnswer(answerId)).toMatchObject({
      status: 'published',
      aiContent: 'AI 原文',
      finalContent: 'AI 原文',
    });
    expect(readQuestion(questionId).status).toBe('published');

    const published = await publicAnswers('owner');
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ id: answerId, content: 'AI 原文' });
  });

  it('已有草稿内容时直接发布保留草稿，不回填 ai_content', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({ ownerUserId: owner.userId, askerUserId: asker.userId, content: '问题' });
    const answerId = seedAnswer({
      questionId,
      ownerUserId: owner.userId,
      aiContent: 'AI 原文',
      finalContent: '已保存的草稿',
    });

    const response = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.answer).toMatchObject({
      ai_content: 'AI 原文',
      final_content: '已保存的草稿',
      status: 'published',
    });
  });

  it('问题不存在或该问题没有回答记录返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const noAnswer = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '尚无回答',
      status: 'pending',
    });

    const missingQuestion = await post('/api/questions/qst_missing/answer/publish', owner.cookie);
    const missingAnswer = await post(`/api/questions/${noAnswer}/answer/publish`, owner.cookie);

    expect(missingQuestion.statusCode).toBe(404);
    expect(missingQuestion.json().error.code).toBe('NOT_FOUND');
    expect(missingAnswer.statusCode).toBe(404);
    expect(missingAnswer.json().error.code).toBe('NOT_FOUND');
  });

  it('提问者本人与其他用户均返回 FORBIDDEN，且不改变状态', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const stranger = await registerUser(app, db, 'stranger');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const byAsker = await post(`/api/questions/${questionId}/answer/publish`, asker.cookie);
    const byStranger = await post(`/api/questions/${questionId}/answer/publish`, stranger.cookie);

    expect(byAsker.statusCode).toBe(403);
    expect(byAsker.json().error.code).toBe('FORBIDDEN');
    expect(byStranger.statusCode).toBe(403);
    expect(readAnswer(answerId).status).toBe('awaiting_review');
    expect(readQuestion(questionId).status).toBe('awaiting_review');
    expect(readLogs()).toHaveLength(0);
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/questions/qst_any/answer/publish',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });

  it('重复发布返回 CONFLICT，且不覆盖首次发布时间', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    const first = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const second = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('CONFLICT');
    expect(second.json().data).toBeUndefined();
    expect(readAnswer(readAnswer(first.json().data.answer.id).id).publishedAt?.toISOString()).toBe(
      first.json().data.answer.published_at,
    );
  });

  it('已拒绝、生成中、已删除的回答均返回 CONFLICT', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    for (const status of ['rejected', 'generating', 'deleted'] as const) {
      const questionId = seedQuestion({
        ownerUserId: owner.userId,
        askerUserId: asker.userId,
        content: `问题 ${status}`,
        status: status === 'generating' ? 'generating' : status,
      });
      seedAnswer({ questionId, ownerUserId: owner.userId, status, aiContent: 'AI 原文' });

      const response = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('CONFLICT');
    }
  });

  it('并发发布只有一次生效，另一条返回 CONFLICT 且库中只有一条 published', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const [first, second] = await Promise.all([
      post(`/api/questions/${questionId}/answer/publish`, owner.cookie),
      post(`/api/questions/${questionId}/answer/publish`, owner.cookie),
    ]);

    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([200, 409]);

    const conflict = first.statusCode === 409 ? first : second;
    expect(conflict.json().error.code).toBe('CONFLICT');

    const publishedRows = db.select().from(answers).where(eq(answers.status, 'published')).all();
    expect(publishedRows).toHaveLength(1);
    expect(publishedRows[0]?.id).toBe(answerId);
    expect(readLogs().filter((log) => log.action === 'answer.publish')).toHaveLength(1);
  });
});

describe('PATCH /api/questions/:id/answer', () => {
  it('修改后发布：final_content 为修改值，ai_content 保持原值，公开列表展示修改后内容', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId, '你平时怎么学习？');
    const staleUpdatedAt = new Date(Date.now() - 60_000);
    db.update(answers).set({ updatedAt: staleUpdatedAt }).where(eq(answers.id, answerId)).run();

    const before = Date.now();
    const response = await patch(`/api/questions/${questionId}/answer`, owner.cookie, {
      content: '  我一般先看文档再动手  ',
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data)).toEqual(['answer']);
    expect(Object.keys(body.data.answer).sort()).toEqual(ANSWER_KEYS);
    expect(body.data.answer).toMatchObject({
      id: answerId,
      ai_content: 'AI 原文',
      final_content: '我一般先看文档再动手',
      status: 'published',
      published_at: expect.any(String),
    });

    const publishedAt = Date.parse(body.data.answer.published_at);
    expect(publishedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(body.data.answer.updated_at)).toBeGreaterThan(staleUpdatedAt.getTime());

    const stored = readAnswer(answerId);
    expect(stored).toMatchObject({
      aiContent: 'AI 原文',
      finalContent: '我一般先看文档再动手',
      status: 'published',
    });
    expect(stored.publishedAt).not.toBeNull();
    expect(readQuestion(questionId).status).toBe('published');

    const published = await publicAnswers('owner');
    expect(published).toHaveLength(1);
    expect(published[0]?.content).toBe('我一般先看文档再动手');
  });

  it('publish 缺省等同于 true', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    const response = await patch(`/api/questions/${questionId}/answer`, owner.cookie, {
      content: '默认发布',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.answer.status).toBe('published');
    expect(readQuestion(questionId).status).toBe('published');
  });

  it('publish 为 false 时仅保存草稿：状态仍待审核、公开不可见、随后可发布', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const draft = await patch(`/api/questions/${questionId}/answer`, owner.cookie, {
      content: '草稿内容',
      publish: false,
    });

    expect(draft.statusCode).toBe(200);
    expect(draft.json().data.answer).toMatchObject({
      ai_content: 'AI 原文',
      final_content: '草稿内容',
      status: 'awaiting_review',
      published_at: null,
    });
    expect(readAnswer(answerId).publishedAt).toBeNull();
    expect(readQuestion(questionId).status).toBe('awaiting_review');
    expect(await publicAnswers('owner')).toHaveLength(0);

    const published = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);

    expect(published.statusCode).toBe(200);
    expect(published.json().data.answer).toMatchObject({
      final_content: '草稿内容',
      status: 'published',
    });
    expect(readQuestion(questionId).status).toBe('published');
    expect((await publicAnswers('owner'))[0]?.content).toBe('草稿内容');
  });

  it('内容为空、纯空白、超长或缺失返回 VALIDATION_ERROR 且不落库', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const payloads: Array<Record<string, unknown>> = [
      { content: '' },
      { content: '    ' },
      { content: 'x'.repeat(2001) },
      { publish: true },
    ];

    for (const payload of payloads) {
      const response = await patch(`/api/questions/${questionId}/answer`, owner.cookie, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }

    expect(readAnswer(answerId)).toMatchObject({
      status: 'awaiting_review',
      finalContent: null,
    });
    expect(readQuestion(questionId).status).toBe('awaiting_review');
    expect(readLogs()).toHaveLength(0);

    const boundary = await patch(`/api/questions/${questionId}/answer`, owner.cookie, {
      content: 'x'.repeat(2000),
      publish: false,
    });
    expect(boundary.statusCode).toBe(200);
  });

  it('提问者本人与其他用户均返回 FORBIDDEN', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const stranger = await registerUser(app, db, 'stranger');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const byAsker = await patch(`/api/questions/${questionId}/answer`, asker.cookie, { content: '越权内容' });
    const byStranger = await patch(`/api/questions/${questionId}/answer`, stranger.cookie, { content: '越权内容' });

    expect(byAsker.statusCode).toBe(403);
    expect(byAsker.json().error.code).toBe('FORBIDDEN');
    expect(byStranger.statusCode).toBe(403);
    expect(readAnswer(answerId).finalContent).toBeNull();
    expect(readLogs()).toHaveLength(0);
  });

  it('问题不存在或没有回答记录返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const noAnswer = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '尚无回答',
      status: 'pending',
    });

    const missingQuestion = await patch('/api/questions/qst_missing/answer', owner.cookie, { content: '内容' });
    const missingAnswer = await patch(`/api/questions/${noAnswer}/answer`, owner.cookie, { content: '内容' });

    expect(missingQuestion.statusCode).toBe(404);
    expect(missingQuestion.json().error.code).toBe('NOT_FOUND');
    expect(missingAnswer.statusCode).toBe(404);
    expect(missingAnswer.json().error.code).toBe('NOT_FOUND');
  });

  it('已发布或已拒绝后再次修改返回 CONFLICT', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const published = seedPending(owner.userId, asker.userId, '已发布问题');
    await post(`/api/questions/${published.questionId}/answer/publish`, owner.cookie);

    const rejected = seedPending(owner.userId, asker.userId, '已拒绝问题');
    await post(`/api/questions/${rejected.questionId}/answer/reject`, owner.cookie);

    const afterPublished = await patch(`/api/questions/${published.questionId}/answer`, owner.cookie, {
      content: '再次修改',
    });
    const afterRejected = await patch(`/api/questions/${rejected.questionId}/answer`, owner.cookie, {
      content: '再次修改',
    });

    expect(afterPublished.statusCode).toBe(409);
    expect(afterPublished.json().error.code).toBe('CONFLICT');
    expect(afterRejected.statusCode).toBe(409);
    expect(afterRejected.json().error.code).toBe('CONFLICT');
    expect(readAnswer(published.answerId).finalContent).toBe('AI 原文');
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/questions/qst_any/answer',
      payload: { content: '内容' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('POST /api/questions/:id/answer/reject', () => {
  it('拒绝成功：回答与问题置为 rejected，公开列表不可见', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const response = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data)).toEqual(['answer']);
    expect(Object.keys(body.data.answer).sort()).toEqual(ANSWER_KEYS);
    expect(body.data.answer).toMatchObject({
      id: answerId,
      ai_content: 'AI 原文',
      final_content: null,
      status: 'rejected',
      published_at: null,
    });

    expect(readAnswer(answerId).status).toBe('rejected');
    expect(readQuestion(questionId).status).toBe('rejected');
    expect(await publicAnswers('owner')).toHaveLength(0);
  });

  it('拒绝后不可再发布或再次拒绝', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    const rejected = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);
    const publish = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const rejectAgain = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);
    const edit = await patch(`/api/questions/${questionId}/answer`, owner.cookie, { content: '拒绝后修改' });

    expect(rejected.statusCode).toBe(200);
    for (const response of [publish, rejectAgain, edit]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('CONFLICT');
    }
    expect(await publicAnswers('owner')).toHaveLength(0);
  });

  it('提问者本人与其他用户均返回 FORBIDDEN', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const stranger = await registerUser(app, db, 'stranger');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const byAsker = await post(`/api/questions/${questionId}/answer/reject`, asker.cookie);
    const byStranger = await post(`/api/questions/${questionId}/answer/reject`, stranger.cookie);

    expect(byAsker.statusCode).toBe(403);
    expect(byAsker.json().error.code).toBe('FORBIDDEN');
    expect(byStranger.statusCode).toBe(403);
    expect(readAnswer(answerId).status).toBe('awaiting_review');
    expect(readLogs()).toHaveLength(0);
  });

  it('问题不存在或没有回答记录返回 NOT_FOUND', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const noAnswer = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '尚无回答',
      status: 'pending',
    });

    const missingQuestion = await post('/api/questions/qst_missing/answer/reject', owner.cookie);
    const missingAnswer = await post(`/api/questions/${noAnswer}/answer/reject`, owner.cookie);

    expect(missingQuestion.statusCode).toBe(404);
    expect(missingAnswer.statusCode).toBe(404);
    expect(missingAnswer.json().error.code).toBe('NOT_FOUND');
  });

  it('已发布后拒绝返回 CONFLICT，公开列表仍可见', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const response = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CONFLICT');
    expect(await publicAnswers('owner')).toHaveLength(1);
  });

  it('未登录返回 AUTH_REQUIRED', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/questions/qst_any/answer/reject',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('AUTH_REQUIRED');
  });
});

describe('operation_logs 留痕', () => {
  it('四种 action 各产生一条记录且字段正确', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const direct = seedPending(owner.userId, asker.userId, '直接发布');
    await post(`/api/questions/${direct.questionId}/answer/publish`, owner.cookie);

    const edited = seedPending(owner.userId, asker.userId, '修改后发布');
    await patch(`/api/questions/${edited.questionId}/answer`, owner.cookie, { content: '修改内容' });

    const draft = seedPending(owner.userId, asker.userId, '仅保存草稿');
    await patch(`/api/questions/${draft.questionId}/answer`, owner.cookie, {
      content: '草稿内容',
      publish: false,
    });

    const rejected = seedPending(owner.userId, asker.userId, '拒绝');
    await post(`/api/questions/${rejected.questionId}/answer/reject`, owner.cookie);

    const logs = readLogs();
    expect(logs).toHaveLength(4);
    expect(logs.map((log) => log.action).sort()).toEqual([
      'answer.edit_draft',
      'answer.edit_publish',
      'answer.publish',
      'answer.reject',
    ]);

    for (const log of logs) {
      expect(log.operatorId).toBe(owner.userId);
      expect(log.targetType).toBe('answer');
      expect(typeof log.targetId).toBe('string');
      expect(Number.isNaN(Date.parse(log.createdAt.toISOString()))).toBe(false);
    }

    const byAction = new Map(logs.map((log) => [log.action, log]));
    expect(byAction.get('answer.publish')?.targetId).toBe(direct.answerId);
    expect(byAction.get('answer.edit_publish')?.targetId).toBe(edited.answerId);
    expect(byAction.get('answer.edit_draft')?.targetId).toBe(draft.answerId);
    expect(byAction.get('answer.reject')?.targetId).toBe(rejected.answerId);

    const details = new Map(
      logs.map((log) => [log.action, JSON.parse(log.detail ?? '{}') as Record<string, unknown>]),
    );
    expect(details.get('answer.publish')).toEqual({
      question_id: direct.questionId,
      content_edited: false,
    });
    expect(details.get('answer.edit_publish')).toEqual({
      question_id: edited.questionId,
      content_edited: true,
    });
    expect(details.get('answer.edit_draft')).toEqual({
      question_id: draft.questionId,
      content_edited: true,
    });
    expect(details.get('answer.reject')).toEqual({
      question_id: rejected.questionId,
      content_edited: false,
    });
  });

  it('校验失败与越权请求不写日志', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    await patch(`/api/questions/${questionId}/answer`, owner.cookie, { content: '  ' });
    await post(`/api/questions/${questionId}/answer/publish`, asker.cookie);

    expect(readLogs()).toHaveLength(0);
  });
});

describe('GET /api/questions/inbox 排除已删除问题', () => {
  it('收件箱与 awaiting_review 计数都不包含 deleted 问题', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const visible = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '正常问题',
      status: 'awaiting_review',
    });
    const deleted = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已删除问题',
      status: 'deleted',
    });
    seedAnswer({ questionId: deleted, ownerUserId: owner.userId, aiContent: '已删除回答' });

    const inbox = await get('/api/questions/inbox', owner.cookie);
    const summary = await get('/api/questions/inbox/summary', owner.cookie);

    expect(inbox.statusCode).toBe(200);
    expect(inbox.json().data.questions.map((item: { id: string }) => item.id)).toEqual([visible]);
    expect(inbox.body).not.toContain('已删除问题');
    expect(inbox.json().data.awaiting_review).toBe(1);
    expect(summary.json().data.awaiting_review).toBe(1);
  });
});
