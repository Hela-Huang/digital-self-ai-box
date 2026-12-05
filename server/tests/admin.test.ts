import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Database } from '../src/db/client.js';
import {
  type AnswerStatus,
  type QuestionStatus,
  answers,
  invitationCodes,
  operationLogs,
  questions,
  users,
} from '../src/db/schema.js';
import { AppError } from '../src/lib/errors.js';
import { newId } from '../src/lib/ids.js';
import { grantAdminRole } from '../src/services/admin.js';
import { findInvitationByCode, hashInviteCode } from '../src/services/invitations.js';
import {
  type RegisteredUser,
  type TempDatabase,
  createTempDatabase,
  registerUser,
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
    // 注册与提问限流放宽：本文件需要批量造用户与问题
    config: testConfig({
      AI_PROVIDER: 'mock',
      AI_MOCK_CHUNK_DELAY_MS: '0',
      RATE_LIMIT_REGISTER_MAX: '500',
      RATE_LIMIT_QUESTION_MAX: '500',
    }),
  });
});

afterEach(async () => {
  await app.close();
  temp.cleanup();
});

function get(url: string, cookie?: string) {
  return app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
}

function post(url: string, cookie: string, payload?: Record<string, unknown>) {
  return app.inject({ method: 'POST', url, headers: { cookie }, payload });
}

function patch(url: string, cookie: string, payload?: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url, headers: { cookie }, payload });
}

function del(url: string, cookie: string) {
  return app.inject({ method: 'DELETE', url, headers: { cookie } });
}

/** 注册账号后直接提升为管理员（走与 CLI 相同的业务函数） */
async function registerAdmin(username = 'admin'): Promise<RegisteredUser> {
  const user = await registerUser(app, db, username);
  grantAdminRole(db, username);
  return user;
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
      updatedAt: now,
    })
    .run();
  return id;
}

/** 待审核问题 + 待审核回答 */
function seedPending(ownerUserId: string, askerUserId: string, content = '问题') {
  const questionId = seedQuestion({ ownerUserId, askerUserId, content, status: 'awaiting_review' });
  const answerId = seedAnswer({ questionId, ownerUserId, status: 'awaiting_review', aiContent: 'AI 原文' });
  return { questionId, answerId };
}

/** 已发布问题 + 已发布回答（公开主页可见） */
function seedPublished(ownerUserId: string, askerUserId: string, content = '已发布问题') {
  const publishedAt = new Date();
  const questionId = seedQuestion({ ownerUserId, askerUserId, content, status: 'published' });
  const answerId = seedAnswer({
    questionId,
    ownerUserId,
    status: 'published',
    aiContent: 'AI 原文',
    finalContent: '发布内容',
    publishedAt,
  });
  return { questionId, answerId };
}

function readLogs(action?: string) {
  const rows = db.select().from(operationLogs).all();
  return action ? rows.filter((row) => row.action === action) : rows;
}

async function publicAnswers(username: string) {
  const response = await get(`/api/public/users/${username}/answers`);
  return response.json().data.answers as Array<{ id: string; content: string }>;
}

const ADMIN_ENDPOINTS: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; payload?: Record<string, unknown> }> = [
  { method: 'GET', url: '/api/admin/users' },
  { method: 'PATCH', url: '/api/admin/users/usr_target', payload: { status: 'restricted' } },
  { method: 'GET', url: '/api/admin/questions' },
  { method: 'DELETE', url: '/api/admin/questions/qst_target' },
  { method: 'GET', url: '/api/admin/answers' },
  { method: 'DELETE', url: '/api/admin/answers/ans_target' },
  { method: 'GET', url: '/api/admin/invitations' },
  { method: 'POST', url: '/api/admin/invitations', payload: { count: 1 } },
  { method: 'PATCH', url: '/api/admin/invitations/inv_target', payload: { status: 'disabled' } },
  { method: 'GET', url: '/api/admin/logs' },
];

const USER_KEYS = [
  'answer_count',
  'created_at',
  'id',
  'nickname',
  'question_count',
  'role',
  'status',
  'username',
];
const QUESTION_KEYS = ['asker', 'content', 'created_at', 'id', 'is_anonymous', 'owner', 'status'];
const ANSWER_KEYS = [
  'ai_content',
  'created_at',
  'final_content',
  'id',
  'owner',
  'published_at',
  'question_content',
  'question_id',
  'status',
  'updated_at',
];
const INVITATION_KEYS = ['created_at', 'created_by', 'expires_at', 'id', 'status', 'used_at', 'used_by'];
const LOG_KEYS = ['action', 'created_at', 'detail', 'id', 'operator', 'target_id', 'target_type'];
const BRIEF_KEYS = ['id', 'nickname', 'username'];

describe('管理接口鉴权', () => {
  it('未登录访问全部管理接口返回 AUTH_REQUIRED', async () => {
    for (const endpoint of ADMIN_ENDPOINTS) {
      const response = await app.inject({
        method: endpoint.method,
        url: endpoint.url,
        payload: endpoint.payload,
      });

      expect(response.statusCode, `${endpoint.method} ${endpoint.url}`).toBe(401);
      expect(response.json().error.code).toBe('AUTH_REQUIRED');
    }

    expect(readLogs()).toHaveLength(0);
  });

  it('普通用户访问全部管理接口返回 FORBIDDEN', async () => {
    const user = await registerUser(app, db, 'normal');

    for (const endpoint of ADMIN_ENDPOINTS) {
      const response = await app.inject({
        method: endpoint.method,
        url: endpoint.url,
        headers: { cookie: user.cookie },
        payload: endpoint.payload,
      });

      expect(response.statusCode, `${endpoint.method} ${endpoint.url}`).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    }

    expect(readLogs()).toHaveLength(0);
  });
});

describe('GET /api/admin/users', () => {
  it('返回契约字段、提问数与回答数，并支持分页', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    await registerUser(app, db, 'third');

    seedQuestion({ ownerUserId: owner.userId, askerUserId: asker.userId, content: '问题一' });
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题二',
      status: 'deleted',
    });
    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题三',
      status: 'published',
    });
    seedAnswer({ questionId, ownerUserId: owner.userId, status: 'published', finalContent: '回答' });

    const first = await get('/api/admin/users?page=1&page_size=2', admin.cookie);
    const body = first.json();

    expect(first.statusCode).toBe(200);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data).sort()).toEqual(['page', 'page_size', 'total', 'users']);
    expect(body.data).toMatchObject({ page: 1, page_size: 2, total: 4 });
    expect(body.data.users).toHaveLength(2);
    expect(Object.keys(body.data.users[0]).sort()).toEqual(USER_KEYS);

    const second = await get('/api/admin/users?page=2&page_size=2', admin.cookie);
    expect(second.json().data).toMatchObject({ page: 2, page_size: 2, total: 4 });
    expect(second.json().data.users).toHaveLength(2);

    const ids = [...body.data.users, ...second.json().data.users].map((item: { id: string }) => item.id);
    expect(new Set(ids).size).toBe(4);

    const all = await get('/api/admin/users?page_size=100', admin.cookie);
    const ownerItem = all
      .json()
      .data.users.find((item: { id: string }) => item.id === owner.userId) as Record<string, unknown>;
    expect(ownerItem).toMatchObject({
      id: owner.userId,
      username: 'owner',
      nickname: 'owner',
      role: 'user',
      status: 'active',
      question_count: 3,
      answer_count: 1,
    });
    expect(Number.isNaN(Date.parse(ownerItem.created_at as string))).toBe(false);

    const adminItem = all
      .json()
      .data.users.find((item: { id: string }) => item.id === admin.userId) as Record<string, unknown>;
    expect(adminItem).toMatchObject({ role: 'admin', question_count: 0, answer_count: 0 });
  });

  it('默认分页为 page=1、page_size=20', async () => {
    const admin = await registerAdmin('admin');
    await registerUser(app, db, 'other');

    const response = await get('/api/admin/users', admin.cookie);

    expect(response.json().data).toMatchObject({ page: 1, page_size: 20, total: 2 });
  });

  it('q 模糊匹配用户名与昵称，无匹配时返回空列表', async () => {
    const admin = await registerAdmin('admin');
    await registerUser(app, db, 'alice');
    await registerUser(app, db, 'bob');
    await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie: admin.cookie },
      payload: { nickname: '运营同学' },
    });

    const byUsername = await get('/api/admin/users?q=ali', admin.cookie);
    const byNickname = await get('/api/admin/users?q=运营', admin.cookie);
    const none = await get('/api/admin/users?q=zzz', admin.cookie);

    expect(byUsername.json().data.users.map((item: { username: string }) => item.username)).toEqual(['alice']);
    expect(byNickname.json().data.users.map((item: { username: string }) => item.username)).toEqual(['admin']);
    expect(none.json().data).toMatchObject({ total: 0, users: [] });
  });

  it('搜索词中的 % 与 _ 按字面量匹配，不当作通配符', async () => {
    const admin = await registerAdmin('admin');
    await registerUser(app, db, 'alice');

    const response = await get('/api/admin/users?q=%25', admin.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.total).toBe(0);
  });

  it('分页参数越界返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');

    const urls = [
      '/api/admin/users?page=0',
      '/api/admin/users?page=-1',
      '/api/admin/users?page=abc',
      '/api/admin/users?page_size=0',
      '/api/admin/users?page_size=101',
      '/api/admin/users?page_size=1.5',
    ];

    for (const url of urls) {
      const response = await get(url, admin.cookie);
      expect(response.statusCode, url).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }

    const boundary = await get('/api/admin/users?page=1&page_size=100', admin.cookie);
    expect(boundary.statusCode).toBe(200);
  });
});

describe('PATCH /api/admin/users/:id', () => {
  it('限制账号：状态更新、写入 user.restrict 日志，被限制账号无法提问 / 聊天 / 审核', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    const response = await patch(`/api/admin/users/${asker.userId}`, admin.cookie, { status: 'restricted' });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data)).toEqual(['user']);
    expect(Object.keys(body.data.user).sort()).toEqual(USER_KEYS);
    expect(body.data.user).toMatchObject({ id: asker.userId, status: 'restricted' });

    const logs = readLogs('user.restrict');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      operatorId: admin.userId,
      action: 'user.restrict',
      targetType: 'user',
      targetId: asker.userId,
      detail: JSON.stringify({ previous_status: 'active' }),
    });
    expect(Number.isNaN(Date.parse(logs[0]!.createdAt.toISOString()))).toBe(false);

    // 受限账号：提问、聊天、审核、发布、改资料全部 403
    const ask = await post('/api/questions', asker.cookie, { owner_username: 'owner', content: '受限后提问' });
    const chat = await post('/api/persona/chat/sync', asker.cookie, { message: '受限后聊天' });
    const publish = await post(`/api/questions/${questionId}/answer/publish`, asker.cookie);
    const profile = await patch('/api/users/me', asker.cookie, { nickname: '受限后改名' });

    for (const denied of [ask, chat, publish, profile]) {
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('FORBIDDEN');
    }
    expect(db.select().from(questions).where(eq(questions.id, questionId)).get()?.status).toBe('awaiting_review');
  });

  it('受限的箱主无法审核与发布，恢复后可正常操作并写入 user.activate 日志', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId);

    await patch(`/api/admin/users/${owner.userId}`, admin.cookie, { status: 'restricted' });

    const publish = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const edit = await patch(`/api/questions/${questionId}/answer`, owner.cookie, { content: '受限修改' });
    const reject = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);

    for (const denied of [publish, edit, reject]) {
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('FORBIDDEN');
    }
    expect(readLogs('answer.publish')).toHaveLength(0);

    const restored = await patch(`/api/admin/users/${owner.userId}`, admin.cookie, { status: 'active' });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().data.user).toMatchObject({ id: owner.userId, status: 'active' });

    const logs = readLogs('user.activate');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      operatorId: admin.userId,
      targetType: 'user',
      targetId: owner.userId,
      detail: JSON.stringify({ previous_status: 'restricted' }),
    });

    const afterRestore = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    expect(afterRestore.statusCode).toBe(200);
    expect(afterRestore.json().data.answer.status).toBe('published');
  });

  it('管理员不能修改自己的状态，且不写日志', async () => {
    const admin = await registerAdmin('admin');
    const before = readLogs('user.restrict').length + readLogs('user.activate').length;

    const response = await patch(`/api/admin/users/${admin.userId}`, admin.cookie, { status: 'restricted' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    expect(db.select().from(users).where(eq(users.id, admin.userId)).get()?.status).toBe('active');
    expect(readLogs('user.restrict').length + readLogs('user.activate').length).toBe(before);
  });

  it('用户不存在返回 NOT_FOUND，状态取值非法返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');
    const target = await registerUser(app, db, 'target');

    const missing = await patch('/api/admin/users/usr_missing', admin.cookie, { status: 'restricted' });
    const invalid = await patch(`/api/admin/users/${target.userId}`, admin.cookie, { status: 'banned' });
    const empty = await patch(`/api/admin/users/${target.userId}`, admin.cookie, {});

    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('VALIDATION_ERROR');
    expect(empty.statusCode).toBe(400);
    expect(readLogs('user.restrict')).toHaveLength(0);
  });
});

describe('GET /api/admin/questions', () => {
  it('返回契约字段，匿名问题不暴露提问者，支持分页与搜索', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const named = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '实名问题内容',
      status: 'published',
    });
    const anonymous = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '匿名问题内容',
      isAnonymous: true,
      status: 'awaiting_review',
    });
    seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '已删除问题',
      status: 'deleted',
    });

    const response = await get('/api/admin/questions', admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['page', 'page_size', 'questions', 'total']);
    expect(body.data).toMatchObject({ page: 1, page_size: 20, total: 3 });

    for (const item of body.data.questions) {
      expect(Object.keys(item).sort()).toEqual(QUESTION_KEYS);
      expect(Object.keys(item.owner).sort()).toEqual(BRIEF_KEYS);
      expect(item.owner).toMatchObject({ id: owner.userId, username: 'owner', nickname: 'owner' });
    }

    const byId = new Map(body.data.questions.map((item: { id: string }) => [item.id, item]));
    expect(byId.get(named)).toMatchObject({
      content: '实名问题内容',
      is_anonymous: false,
      status: 'published',
      asker: { id: asker.userId, username: 'asker', nickname: 'asker' },
    });
    expect(byId.get(anonymous)).toMatchObject({ is_anonymous: true, asker: null });
    expect(byId.get(anonymous)).toHaveProperty('asker', null);
    // 已删除的问题仍然出现在管理列表中，便于追溯
    expect(body.data.questions.map((item: { status: string }) => item.status)).toContain('deleted');

    const page = await get('/api/admin/questions?page=2&page_size=2', admin.cookie);
    expect(page.json().data).toMatchObject({ page: 2, page_size: 2, total: 3 });
    expect(page.json().data.questions).toHaveLength(1);

    const byContent = await get('/api/admin/questions?q=匿名', admin.cookie);
    expect(byContent.json().data.total).toBe(1);
    expect(byContent.json().data.questions[0].id).toBe(anonymous);

    const byOwner = await get('/api/admin/questions?q=owner', admin.cookie);
    expect(byOwner.json().data.total).toBe(3);

    const none = await get('/api/admin/questions?q=不存在', admin.cookie);
    expect(none.json().data).toMatchObject({ total: 0, questions: [] });
  });

  it('分页参数越界返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');

    for (const url of ['/api/admin/questions?page=0', '/api/admin/questions?page_size=101']) {
      const response = await get(url, admin.cookie);
      expect(response.statusCode, url).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('DELETE /api/admin/questions/:id', () => {
  it('软删除后公开接口与箱主收件箱均不可见，且写入 question.delete 日志', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPublished(owner.userId, asker.userId, '违规问题');
    const kept = seedPublished(owner.userId, asker.userId, '正常问题');

    expect(await publicAnswers('owner')).toHaveLength(2);

    const response = await del(`/api/admin/questions/${questionId}`, admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data)).toEqual(['question']);
    expect(Object.keys(body.data.question).sort()).toEqual(QUESTION_KEYS);
    expect(body.data.question).toMatchObject({ id: questionId, status: 'deleted' });
    expect(db.select().from(questions).where(eq(questions.id, questionId)).get()?.status).toBe('deleted');

    const visible = await publicAnswers('owner');
    expect(visible.map((item) => item.id)).toEqual([kept.answerId]);

    const inbox = await get('/api/questions/inbox', owner.cookie);
    const inboxIds = inbox.json().data.questions.map((item: { id: string }) => item.id);
    expect(inboxIds).not.toContain(questionId);
    expect(inboxIds).toContain(kept.questionId);

    const logs = readLogs('question.delete');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      operatorId: admin.userId,
      action: 'question.delete',
      targetType: 'question',
      targetId: questionId,
      detail: JSON.stringify({ previous_status: 'published' }),
    });
    // 管理员删除不改动回答内容
    const answerRow = db.select().from(answers).where(eq(answers.id, answerId)).get();
    expect(answerRow).toMatchObject({ aiContent: 'AI 原文', finalContent: '发布内容', status: 'published' });
  });

  it('删除待审核问题后箱主不能再审核，内容不会重新公开', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPending(owner.userId, asker.userId, '待审核违规问题');

    const response = await del(`/api/admin/questions/${questionId}`, admin.cookie);
    expect(response.statusCode).toBe(200);

    const publish = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    const edit = await patch(`/api/questions/${questionId}/answer`, owner.cookie, { content: '重新发布' });
    const reject = await post(`/api/questions/${questionId}/answer/reject`, owner.cookie);

    for (const denied of [publish, edit, reject]) {
      expect(denied.statusCode).toBe(409);
      expect(denied.json().error.code).toBe('CONFLICT');
    }
    expect(db.select().from(questions).where(eq(questions.id, questionId)).get()?.status).toBe('deleted');
    expect(await publicAnswers('owner')).toHaveLength(0);
    expect(readLogs('answer.publish')).toHaveLength(0);
  });

  it('问题不存在返回 NOT_FOUND，重复删除返回 CONFLICT', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const questionId = seedQuestion({ ownerUserId: owner.userId, askerUserId: asker.userId, content: '问题' });

    const missing = await del('/api/admin/questions/qst_missing', admin.cookie);
    const first = await del(`/api/admin/questions/${questionId}`, admin.cookie);
    const second = await del(`/api/admin/questions/${questionId}`, admin.cookie);

    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('CONFLICT');
    expect(readLogs('question.delete')).toHaveLength(1);
  });
});

describe('GET /api/admin/answers', () => {
  it('返回契约字段，支持分页与搜索', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const published = seedPublished(owner.userId, asker.userId, '已发布问题');
    const pending = seedPending(owner.userId, asker.userId, '待审核问题');

    const response = await get('/api/admin/answers', admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['answers', 'page', 'page_size', 'total']);
    expect(body.data).toMatchObject({ page: 1, page_size: 20, total: 2 });

    for (const item of body.data.answers) {
      expect(Object.keys(item).sort()).toEqual(ANSWER_KEYS);
      expect(Object.keys(item.owner).sort()).toEqual(BRIEF_KEYS);
      expect(item.owner).toMatchObject({ id: owner.userId, username: 'owner', nickname: 'owner' });
    }

    const byId = new Map(body.data.answers.map((item: { id: string }) => [item.id, item]));
    expect(byId.get(published.answerId)).toMatchObject({
      question_id: published.questionId,
      question_content: '已发布问题',
      status: 'published',
      ai_content: 'AI 原文',
      final_content: '发布内容',
      published_at: expect.any(String),
    });
    expect(byId.get(pending.answerId)).toMatchObject({
      status: 'awaiting_review',
      ai_content: 'AI 原文',
      final_content: null,
      published_at: null,
    });

    const byQuestion = await get('/api/admin/answers?q=待审核', admin.cookie);
    expect(byQuestion.json().data.total).toBe(1);
    expect(byQuestion.json().data.answers[0].id).toBe(pending.answerId);

    const byContent = await get('/api/admin/answers?q=发布内容', admin.cookie);
    expect(byContent.json().data.answers.map((item: { id: string }) => item.id)).toEqual([published.answerId]);

    const byOwner = await get('/api/admin/answers?q=owner', admin.cookie);
    expect(byOwner.json().data.total).toBe(2);

    const page = await get('/api/admin/answers?page=2&page_size=1', admin.cookie);
    expect(page.json().data).toMatchObject({ page: 2, page_size: 1, total: 2 });
    expect(page.json().data.answers).toHaveLength(1);
  });

  it('分页参数越界返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');

    for (const url of ['/api/admin/answers?page=0', '/api/admin/answers?page_size=101']) {
      const response = await get(url, admin.cookie);
      expect(response.statusCode, url).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('DELETE /api/admin/answers/:id', () => {
  it('软删除后公开接口不可见、箱主不能再审核，且不改动内容', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { answerId } = seedPublished(owner.userId, asker.userId, '违规回答');

    expect(await publicAnswers('owner')).toHaveLength(1);

    const response = await del(`/api/admin/answers/${answerId}`, admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data)).toEqual(['answer']);
    expect(Object.keys(body.data.answer).sort()).toEqual(ANSWER_KEYS);
    expect(body.data.answer).toMatchObject({
      id: answerId,
      status: 'deleted',
      ai_content: 'AI 原文',
      final_content: '发布内容',
    });

    const stored = db.select().from(answers).where(eq(answers.id, answerId)).get();
    expect(stored).toMatchObject({ status: 'deleted', aiContent: 'AI 原文', finalContent: '发布内容' });
    expect(await publicAnswers('owner')).toHaveLength(0);

    const publish = await post(`/api/questions/${body.data.answer.question_id}/answer/publish`, owner.cookie);
    const edit = await patch(`/api/questions/${body.data.answer.question_id}/answer`, owner.cookie, {
      content: '重新发布',
    });
    const reject = await post(`/api/questions/${body.data.answer.question_id}/answer/reject`, owner.cookie);

    for (const denied of [publish, edit, reject]) {
      expect(denied.statusCode).toBe(409);
      expect(denied.json().error.code).toBe('CONFLICT');
    }
    expect(await publicAnswers('owner')).toHaveLength(0);

    const logs = readLogs('answer.delete');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      operatorId: admin.userId,
      action: 'answer.delete',
      targetType: 'answer',
      targetId: answerId,
      detail: JSON.stringify({ previous_status: 'published' }),
    });
  });

  it('删除待审核回答后箱主无法发布', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPending(owner.userId, asker.userId);

    const response = await del(`/api/admin/answers/${answerId}`, admin.cookie);
    expect(response.statusCode).toBe(200);

    const publish = await post(`/api/questions/${questionId}/answer/publish`, owner.cookie);
    expect(publish.statusCode).toBe(409);
    expect(publish.json().error.code).toBe('CONFLICT');
    expect(await publicAnswers('owner')).toHaveLength(0);
  });

  it('回答不存在返回 NOT_FOUND，重复删除返回 CONFLICT', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { answerId } = seedPending(owner.userId, asker.userId);

    const missing = await del('/api/admin/answers/ans_missing', admin.cookie);
    const first = await del(`/api/admin/answers/${answerId}`, admin.cookie);
    const second = await del(`/api/admin/answers/${answerId}`, admin.cookie);

    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(readLogs('answer.delete')).toHaveLength(1);
  });
});

describe('邀请码管理', () => {
  it('POST 创建返回明文一次，数据库只存哈希，并写入 invitation.create 日志', async () => {
    const admin = await registerAdmin('admin');

    const response = await post('/api/admin/invitations', admin.cookie, {
      count: 3,
      expires_at: '2026-12-31T23:59:59.999Z',
    });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['invitations']);
    expect(body.data.invitations).toHaveLength(3);

    for (const item of body.data.invitations) {
      expect(Object.keys(item).sort()).toEqual(['code', 'expires_at', 'id']);
      expect(item.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(item.expires_at).toBe('2026-12-31T23:59:59.999Z');

      const row = findInvitationByCode(db, item.code);
      expect(row?.id).toBe(item.id);
      expect(row?.codeHash).toBe(hashInviteCode(item.code));
      expect(row?.codeHash).not.toBe(item.code);
      expect(row?.status).toBe('available');
      expect(row?.createdBy).toBe(admin.userId);
    }

    const dump = JSON.stringify(db.select().from(invitationCodes).all());
    for (const item of body.data.invitations) {
      expect(dump).not.toContain(item.code);
      expect(dump).not.toContain(item.code.replace(/-/g, ''));
    }

    const logs = readLogs('invitation.create');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      operatorId: admin.userId,
      action: 'invitation.create',
      targetType: 'invitation',
      detail: JSON.stringify({ count: 3 }),
    });
  });

  it('count 缺省为 1，越界或非法 expires_at 返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');

    const single = await post('/api/admin/invitations', admin.cookie, {});
    expect(single.statusCode).toBe(201);
    expect(single.json().data.invitations).toHaveLength(1);
    expect(single.json().data.invitations[0].expires_at).toBeNull();

    const noBody = await app.inject({
      method: 'POST',
      url: '/api/admin/invitations',
      headers: { cookie: admin.cookie },
    });
    expect(noBody.statusCode).toBe(201);

    for (const payload of [{ count: 0 }, { count: 101 }, { count: 1.5 }, { count: '3' }, { expires_at: 'not-a-date' }]) {
      const response = await post('/api/admin/invitations', admin.cookie, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }

    const boundary = await post('/api/admin/invitations', admin.cookie, { count: 100 });
    expect(boundary.statusCode).toBe(201);
    expect(boundary.json().data.invitations).toHaveLength(100);
  });

  it('GET 列表不返回明文邀请码，字段含使用人与创建人摘要', async () => {
    const admin = await registerAdmin('admin');
    const created = await post('/api/admin/invitations', admin.cookie, { count: 2 });
    const codes = created.json().data.invitations as Array<{ id: string; code: string }>;
    // 用其中一个邀请码注册，构造已使用状态
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'invited', password: 'password1', invite_code: codes[0]!.code },
    });

    const response = await get('/api/admin/invitations', admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['invitations', 'page', 'page_size', 'total']);
    // 注册管理员与被邀请用户都会消耗邀请码，总数以库内实际行数为准
    expect(body.data.total).toBe(db.select().from(invitationCodes).all().length);
    expect(body.data.invitations).toHaveLength(body.data.total);

    for (const item of body.data.invitations) {
      expect(Object.keys(item).sort()).toEqual(INVITATION_KEYS);
      expect(item).not.toHaveProperty('code');
      expect(item).not.toHaveProperty('code_hash');
    }

    for (const item of codes) {
      expect(response.body).not.toContain(item.code);
    }
    expect(response.body).not.toContain('code_hash');

    const used = body.data.invitations.find((item: { id: string }) => item.id === codes[0]!.id);
    expect(used).toMatchObject({
      status: 'used',
      expires_at: null,
      used_by: { username: 'invited', nickname: 'invited' },
      created_by: { id: admin.userId, username: 'admin', nickname: 'admin' },
    });
    expect(Number.isNaN(Date.parse(used.used_at))).toBe(false);

    const available = body.data.invitations.find((item: { id: string }) => item.id === codes[1]!.id);
    expect(available).toMatchObject({ status: 'available', used_by: null, used_at: null });
  });

  it('GET 分页生效且 page_size 越界返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');
    await post('/api/admin/invitations', admin.cookie, { count: 3 });

    const first = await get('/api/admin/invitations?page=1&page_size=2', admin.cookie);
    const second = await get('/api/admin/invitations?page=2&page_size=2', admin.cookie);
    const total = db.select().from(invitationCodes).all().length;

    expect(first.json().data).toMatchObject({ page: 1, page_size: 2, total });
    expect(first.json().data.invitations).toHaveLength(2);
    expect(second.json().data.invitations).toHaveLength(Math.max(0, total - 2));

    for (const url of ['/api/admin/invitations?page=0', '/api/admin/invitations?page_size=101']) {
      const response = await get(url, admin.cookie);
      expect(response.statusCode, url).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('PATCH 停用与恢复未使用的邀请码，并写入对应日志', async () => {
    const admin = await registerAdmin('admin');
    const created = await post('/api/admin/invitations', admin.cookie, { count: 1 });
    const invitation = created.json().data.invitations[0] as { id: string; code: string };

    const disabled = await patch(`/api/admin/invitations/${invitation.id}`, admin.cookie, { status: 'disabled' });
    expect(disabled.statusCode).toBe(200);
    expect(Object.keys(disabled.json().data)).toEqual(['invitation']);
    expect(Object.keys(disabled.json().data.invitation).sort()).toEqual(INVITATION_KEYS);
    expect(disabled.json().data.invitation).toMatchObject({ id: invitation.id, status: 'disabled' });

    // 停用后无法用于注册
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'blocked', password: 'password1', invite_code: invitation.code },
    });
    expect(register.statusCode).toBe(400);
    expect(register.json().error.code).toBe('INVITE_DISABLED');

    const enabled = await patch(`/api/admin/invitations/${invitation.id}`, admin.cookie, { status: 'available' });
    expect(enabled.statusCode).toBe(200);
    expect(enabled.json().data.invitation).toMatchObject({ status: 'available' });

    const usable = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'unblocked', password: 'password1', invite_code: invitation.code },
    });
    expect(usable.statusCode).toBe(201);

    const disableLog = readLogs('invitation.disable');
    const enableLog = readLogs('invitation.enable');
    expect(disableLog).toHaveLength(1);
    expect(disableLog[0]).toMatchObject({
      operatorId: admin.userId,
      targetType: 'invitation',
      targetId: invitation.id,
      detail: JSON.stringify({ previous_status: 'available' }),
    });
    expect(enableLog).toHaveLength(1);
    expect(enableLog[0]).toMatchObject({
      operatorId: admin.userId,
      targetType: 'invitation',
      targetId: invitation.id,
      detail: JSON.stringify({ previous_status: 'disabled' }),
    });
  });

  it('PATCH 已使用的邀请码返回 CONFLICT，不存在返回 NOT_FOUND，非法状态返回 VALIDATION_ERROR', async () => {
    const admin = await registerAdmin('admin');
    const created = await post('/api/admin/invitations', admin.cookie, { count: 2 });
    const [usedCode, spare] = created.json().data.invitations as Array<{ id: string; code: string }>;

    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'consumer', password: 'password1', invite_code: usedCode!.code },
    });

    const used = await patch(`/api/admin/invitations/${usedCode!.id}`, admin.cookie, { status: 'disabled' });
    const missing = await patch('/api/admin/invitations/inv_missing', admin.cookie, { status: 'disabled' });
    const invalid = await patch(`/api/admin/invitations/${spare!.id}`, admin.cookie, { status: 'used' });

    expect(used.statusCode).toBe(409);
    expect(used.json().error.code).toBe('CONFLICT');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('VALIDATION_ERROR');

    expect(readLogs('invitation.disable')).toHaveLength(0);
    expect(db.select().from(invitationCodes).where(eq(invitationCodes.id, usedCode!.id)).get()?.status).toBe('used');
  });
});

describe('GET /api/admin/logs', () => {
  it('返回契约字段与操作人摘要，按时间倒序并支持分页', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId } = seedPublished(owner.userId, asker.userId);

    await patch(`/api/admin/users/${asker.userId}`, admin.cookie, { status: 'restricted' });
    await del(`/api/admin/questions/${questionId}`, admin.cookie);

    const response = await get('/api/admin/logs', admin.cookie);
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['logs', 'page', 'page_size', 'total']);
    expect(body.data).toMatchObject({ page: 1, page_size: 20 });

    for (const item of body.data.logs) {
      expect(Object.keys(item).sort()).toEqual(LOG_KEYS);
      expect(Number.isNaN(Date.parse(item.created_at))).toBe(false);
    }

    const actions = body.data.logs.map((item: { action: string }) => item.action);
    expect(actions[0]).toBe('question.delete');
    expect(actions[1]).toBe('user.restrict');
    expect(actions).toContain('admin.grant');

    const deleteLog = body.data.logs[0];
    expect(deleteLog).toMatchObject({
      action: 'question.delete',
      target_type: 'question',
      target_id: questionId,
      operator: { id: admin.userId, username: 'admin', nickname: 'admin' },
    });
    expect(JSON.parse(deleteLog.detail)).toEqual({ previous_status: 'published' });

    const paged = await get('/api/admin/logs?page=2&page_size=1', admin.cookie);
    expect(paged.json().data).toMatchObject({ page: 2, page_size: 1 });
    expect(paged.json().data.logs).toHaveLength(1);

    for (const url of ['/api/admin/logs?page=0', '/api/admin/logs?page_size=101']) {
      const invalid = await get(url, admin.cookie);
      expect(invalid.statusCode, url).toBe(400);
      expect(invalid.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('操作人缺失时 operator 为 null', async () => {
    const admin = await registerAdmin('admin');
    db.insert(operationLogs)
      .values({
        id: newId('log'),
        operatorId: null,
        action: 'system.boot',
        targetType: 'system',
        targetId: null,
        detail: null,
        createdAt: new Date(),
      })
      .run();

    const response = await get('/api/admin/logs?q=system', admin.cookie);
    const systemLog = response
      .json()
      .data.logs.find((item: { action: string }) => item.action === 'system.boot');

    expect(systemLog).toMatchObject({ operator: null, target_id: null, detail: null });
  });
});

describe('管理写操作留痕完整性', () => {
  it('七类管理写操作各产生一条字段正确的日志', async () => {
    const admin = await registerAdmin('admin');
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const { questionId, answerId } = seedPublished(owner.userId, asker.userId);

    await patch(`/api/admin/users/${asker.userId}`, admin.cookie, { status: 'restricted' });
    await patch(`/api/admin/users/${asker.userId}`, admin.cookie, { status: 'active' });
    await del(`/api/admin/questions/${questionId}`, admin.cookie);
    await del(`/api/admin/answers/${answerId}`, admin.cookie);
    const created = await post('/api/admin/invitations', admin.cookie, { count: 2 });
    const invitations = created.json().data.invitations as Array<{ id: string }>;
    await patch(`/api/admin/invitations/${invitations[0]!.id}`, admin.cookie, { status: 'disabled' });
    await patch(`/api/admin/invitations/${invitations[1]!.id}`, admin.cookie, { status: 'disabled' });
    await patch(`/api/admin/invitations/${invitations[1]!.id}`, admin.cookie, { status: 'available' });

    const expected: Array<[string, string, string | null, Record<string, unknown>]> = [
      ['user.restrict', 'user', asker.userId, { previous_status: 'active' }],
      ['user.activate', 'user', asker.userId, { previous_status: 'restricted' }],
      ['question.delete', 'question', questionId, { previous_status: 'published' }],
      ['answer.delete', 'answer', answerId, { previous_status: 'published' }],
      ['invitation.create', 'invitation', null, { count: 2 }],
      ['invitation.disable', 'invitation', invitations[0]!.id, { previous_status: 'available' }],
      ['invitation.disable', 'invitation', invitations[1]!.id, { previous_status: 'available' }],
      ['invitation.enable', 'invitation', invitations[1]!.id, { previous_status: 'disabled' }],
    ];

    for (const [action, targetType, targetId, detail] of expected) {
      const logs = readLogs(action).filter((log) => log.targetId === targetId);
      expect(logs, `${action} ${targetId ?? ''}`).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        operatorId: admin.userId,
        action,
        targetType,
        targetId,
        detail: JSON.stringify(detail),
      });
      expect(Number.isNaN(Date.parse(logs[0]!.createdAt.toISOString()))).toBe(false);
    }

    expect(readLogs('user.restrict')).toHaveLength(1);
    expect(readLogs('user.activate')).toHaveLength(1);
    expect(readLogs('question.delete')).toHaveLength(1);
    expect(readLogs('answer.delete')).toHaveLength(1);
    expect(readLogs('invitation.create')).toHaveLength(1);
    expect(readLogs('invitation.disable')).toHaveLength(2);
    expect(readLogs('invitation.enable')).toHaveLength(1);
  });
});

describe('admin:grant 管理员引导', () => {
  it('提升指定用户为管理员并写入 admin.grant 日志，重复执行幂等', async () => {
    const user = await registerUser(app, db, 'promoted');

    const first = grantAdminRole(db, 'promoted');
    expect(first).toMatchObject({ changed: true, user: { id: user.userId, username: 'promoted', role: 'admin' } });
    expect(db.select().from(users).where(eq(users.id, user.userId)).get()?.role).toBe('admin');

    const second = grantAdminRole(db, 'promoted');
    expect(second).toMatchObject({ changed: false, user: { role: 'admin' } });
    expect(db.select().from(users).where(eq(users.id, user.userId)).get()?.role).toBe('admin');

    const logs = readLogs('admin.grant');
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      operatorId: user.userId,
      action: 'admin.grant',
      targetType: 'user',
      targetId: user.userId,
      detail: JSON.stringify({ previous_role: 'user', changed: true }),
    });
    expect(logs[1]).toMatchObject({ detail: JSON.stringify({ previous_role: 'admin', changed: false }) });
  });

  it('提升后可访问管理接口，未提升的用户仍被拒绝', async () => {
    const promoted = await registerUser(app, db, 'promoted');
    const normal = await registerUser(app, db, 'normal');
    grantAdminRole(db, 'promoted');

    const allowed = await get('/api/admin/users', promoted.cookie);
    const denied = await get('/api/admin/users', normal.cookie);

    expect(allowed.statusCode).toBe(200);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('FORBIDDEN');
  });

  it('用户不存在或用户名为空时抛错且不写日志', () => {
    const before = readLogs('admin.grant').length;

    expect(() => grantAdminRole(db, 'nobody')).toThrow(AppError);
    expect(() => grantAdminRole(db, '   ')).toThrow(AppError);

    try {
      grantAdminRole(db, 'nobody');
      expect.unreachable('应当抛出错误');
    } catch (error) {
      expect((error as AppError).code).toBe('NOT_FOUND');
    }

    expect(readLogs('admin.grant')).toHaveLength(before);
  });
});
