import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
      status: options.status ?? 'published',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

interface SeedAnswerOptions {
  questionId: string;
  ownerUserId: string;
  status: AnswerStatus;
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
      status: options.status,
      publishedAt: options.publishedAt ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

function get(url: string) {
  return app.inject({ method: 'GET', url });
}

describe('GET /api/public/users/:username', () => {
  it('返回昵称、头像、简介与注册时间', async () => {
    const owner = await registerUser(app, db, 'owner');
    await app.inject({
      method: 'PATCH',
      url: '/api/users/me',
      headers: { cookie: owner.cookie },
      payload: {
        nickname: '小明',
        avatar: 'https://example.com/avatar.png',
        bio: '欢迎来提问',
      },
    });

    const response = await get('/api/public/users/owner');
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(Object.keys(body)).toEqual(['data']);
    expect(Object.keys(body.data)).toEqual(['profile']);
    expect(Object.keys(body.data.profile).sort()).toEqual([
      'avatar',
      'bio',
      'created_at',
      'nickname',
      'username',
    ]);
    expect(body.data.profile).toMatchObject({
      username: 'owner',
      nickname: '小明',
      avatar: 'https://example.com/avatar.png',
      bio: '欢迎来提问',
    });
    expect(Number.isNaN(Date.parse(body.data.profile.created_at))).toBe(false);
  });

  it('头像与简介为空时返回 null', async () => {
    await registerUser(app, db, 'owner');

    const response = await get('/api/public/users/owner');

    expect(response.statusCode).toBe(200);
    expect(response.json().data.profile).toMatchObject({ avatar: null, bio: null });
  });

  it('用户不存在返回 404', async () => {
    const response = await get('/api/public/users/nobody');

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('无需登录即可访问', async () => {
    await registerUser(app, db, 'owner');

    const response = await get('/api/public/users/owner');

    expect(response.statusCode).toBe(200);
  });
});

describe('GET /api/public/users/:username/answers', () => {
  it('只返回已发布且问题未删除、最终内容非空的回答', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const visibleQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '可见问题',
      status: 'published',
    });
    const visible = seedAnswer({
      questionId: visibleQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      aiContent: 'AI 原文',
      finalContent: '发布内容',
      publishedAt: new Date(),
    });

    const awaitingQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '待审核问题',
      status: 'awaiting_review',
    });
    seedAnswer({
      questionId: awaitingQuestion,
      ownerUserId: owner.userId,
      status: 'awaiting_review',
      aiContent: '待审核内容',
    });

    const generatingQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '生成中问题',
      status: 'generating',
    });
    seedAnswer({
      questionId: generatingQuestion,
      ownerUserId: owner.userId,
      status: 'generating',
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

    const deletedAnswerQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '回答已删除',
      status: 'published',
    });
    seedAnswer({
      questionId: deletedAnswerQuestion,
      ownerUserId: owner.userId,
      status: 'deleted',
      finalContent: '已删除的回答',
      publishedAt: new Date(),
    });

    const deletedQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '问题已删除',
      status: 'deleted',
    });
    seedAnswer({
      questionId: deletedQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      finalContent: '问题删除后的回答',
      publishedAt: new Date(),
    });

    const emptyFinalQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '最终内容为空',
      status: 'published',
    });
    seedAnswer({
      questionId: emptyFinalQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      aiContent: '只有 AI 原文',
      finalContent: '   ',
      publishedAt: new Date(),
    });

    const response = await get('/api/public/users/owner/answers');
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.data.total).toBe(1);
    expect(body.data.answers).toHaveLength(1);
    expect(body.data.answers[0]).toEqual({
      id: visible,
      question: { content: '可见问题', is_anonymous: false },
      content: '发布内容',
      published_at: expect.any(String),
    });
    expect(Object.keys(body.data.answers[0]).sort()).toEqual([
      'content',
      'id',
      'published_at',
      'question',
    ]);
    expect(Object.keys(body.data.answers[0].question).sort()).toEqual(['content', 'is_anonymous']);
  });

  it('不返回任何提问者身份字段，匿名问题只暴露布尔值', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'secret_asker');

    const namedQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '实名问题',
      isAnonymous: false,
      status: 'published',
    });
    seedAnswer({
      questionId: namedQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      finalContent: '实名回答',
      publishedAt: new Date(),
    });

    const anonymousQuestion = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '匿名问题',
      isAnonymous: true,
      status: 'published',
    });
    seedAnswer({
      questionId: anonymousQuestion,
      ownerUserId: owner.userId,
      status: 'published',
      finalContent: '匿名回答',
      publishedAt: new Date(),
    });

    const response = await get('/api/public/users/owner/answers');
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.data.answers.map((item: { question: { is_anonymous: boolean } }) => item.question.is_anonymous)).toEqual([
      true,
      false,
    ]);
    expect(response.body).not.toContain('secret_asker');
    expect(response.body).not.toContain('asker_user_id');
    expect(response.body).not.toContain('nickname');
    expect(response.body).not.toContain('avatar');
  });

  it('不暴露任何会话消息', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');

    const conversationId = newId('conv');
    db.insert(conversations)
      .values({ id: conversationId, ownerUserId: owner.userId, createdAt: new Date(), updatedAt: new Date() })
      .run();
    db.insert(messages)
      .values({
        id: newId('msg'),
        conversationId,
        senderType: 'user',
        content: '私密会话内容不应外泄',
        scene: 'persona_chat',
        status: 'success',
        createdAt: new Date(),
      })
      .run();

    const questionId = seedQuestion({
      ownerUserId: owner.userId,
      askerUserId: asker.userId,
      content: '公开问题',
      status: 'published',
    });
    seedAnswer({
      questionId,
      ownerUserId: owner.userId,
      status: 'published',
      finalContent: '公开回答',
      publishedAt: new Date(),
    });

    const profile = await get('/api/public/users/owner');
    const answers = await get('/api/public/users/owner/answers');

    expect(profile.statusCode).toBe(200);
    expect(answers.statusCode).toBe(200);
    expect(profile.body).not.toContain('私密会话内容不应外泄');
    expect(answers.body).not.toContain('私密会话内容不应外泄');
  });

  it('按发布时间倒序返回', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const base = Date.now();

    const ids: string[] = [];
    for (const offset of [0, 3, 1, 2]) {
      const questionId = seedQuestion({
        ownerUserId: owner.userId,
        askerUserId: asker.userId,
        content: `问题 ${offset}`,
        status: 'published',
      });
      ids.push(
        seedAnswer({
          questionId,
          ownerUserId: owner.userId,
          status: 'published',
          finalContent: `回答 ${offset}`,
          publishedAt: new Date(base + offset * 1000),
        }),
      );
    }

    const response = await get('/api/public/users/owner/answers');
    const items = response.json().data.answers as Array<{ id: string; published_at: string }>;

    expect(response.statusCode).toBe(200);
    expect(items.map((item) => item.id)).toEqual([ids[1], ids[3], ids[2], ids[0]]);
    const times = items.map((item) => Date.parse(item.published_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('默认分页为 page=1、page_size=10，并返回总数', async () => {
    const owner = await registerUser(app, db, 'owner');
    const asker = await registerUser(app, db, 'asker');
    const base = Date.now();

    for (let index = 0; index < 12; index += 1) {
      const questionId = seedQuestion({
        ownerUserId: owner.userId,
        askerUserId: asker.userId,
        content: `问题 ${index}`,
        status: 'published',
      });
      seedAnswer({
        questionId,
        ownerUserId: owner.userId,
        status: 'published',
        finalContent: `回答 ${index}`,
        publishedAt: new Date(base + index * 1000),
      });
    }

    const first = await get('/api/public/users/owner/answers');
    const second = await get('/api/public/users/owner/answers?page=2');
    const large = await get('/api/public/users/owner/answers?page=1&page_size=50');
    const empty = await get('/api/public/users/owner/answers?page=3');

    expect(first.json().data).toMatchObject({ page: 1, page_size: 10, total: 12 });
    expect(first.json().data.answers).toHaveLength(10);
    expect(first.json().data.answers[0].content).toBe('回答 11');

    expect(second.json().data).toMatchObject({ page: 2, page_size: 10, total: 12 });
    expect(second.json().data.answers).toHaveLength(2);
    expect(second.json().data.answers[0].content).toBe('回答 1');

    expect(large.json().data.answers).toHaveLength(12);

    expect(empty.json().data).toMatchObject({ page: 3, page_size: 10, total: 12 });
    expect(empty.json().data.answers).toEqual([]);
  });

  it('分页参数越界返回 VALIDATION_ERROR', async () => {
    await registerUser(app, db, 'owner');

    const urls = [
      '/api/public/users/owner/answers?page=0',
      '/api/public/users/owner/answers?page=-1',
      '/api/public/users/owner/answers?page=abc',
      '/api/public/users/owner/answers?page_size=0',
      '/api/public/users/owner/answers?page_size=51',
      '/api/public/users/owner/answers?page_size=1.5',
    ];

    for (const url of urls) {
      const response = await get(url);
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('用户不存在返回 404', async () => {
    const response = await get('/api/public/users/nobody/answers');

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('无公开回答时返回空列表', async () => {
    await registerUser(app, db, 'owner');

    const response = await get('/api/public/users/owner/answers');

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ answers: [], page: 1, page_size: 10, total: 0 });
  });
});
