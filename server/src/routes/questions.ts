import type { FastifyPluginAsync } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/client.js';
import type { JobQueue } from '../jobs/queue.js';
import {
  createQuestionSchema,
  emptyBodySchema,
  idempotencyKeySchema,
  questionParamsSchema,
  updateAnswerSchema,
} from '../lib/schemas.js';
import { parseInput } from '../lib/validation.js';
import { editAnswer, publishAnswer, rejectAnswer } from '../services/answers.js';
import {
  countAwaitingReview,
  createQuestion,
  getOwnerAnswer,
  getQuestionDetail,
  listInbox,
  loadOwnerQuestion,
  requireRegenerableQuestion,
} from '../services/questions.js';

interface QuestionsRoutesOptions {
  db: Database;
  config: AppConfig;
  queue: JobQueue;
}

function readIdempotencyKey(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return undefined;
  return parseInput(idempotencyKeySchema, value);
}

export const questionsRoutes: FastifyPluginAsync<QuestionsRoutesOptions> = async (app, options) => {
  const { db, config, queue } = options;
  const guard = [app.requireAuth, app.requireActiveUser];

  app.get('/api/questions/inbox/summary', { preHandler: guard }, async (request) => {
    return { data: { awaiting_review: countAwaitingReview(db, request.user!.id) } };
  });

  app.get('/api/questions/inbox', { preHandler: guard }, async (request) => {
    return { data: listInbox(db, request.user!.id) };
  });

  app.post(
    '/api/questions',
    {
      preHandler: guard,
      config: {
        rateLimit: {
          max: config.rateLimitQuestionMax,
          timeWindow: config.rateLimitQuestionWindowMs,
          groupId: 'questions:create',
        },
      },
    },
    async (request, reply) => {
      const input = parseInput(createQuestionSchema, request.body);
      const idempotencyKey = readIdempotencyKey(request.headers['idempotency-key']);

      const { question, created } = createQuestion(db, {
        askerUserId: request.user!.id,
        ownerUsername: input.owner_username,
        content: input.content,
        isAnonymous: input.is_anonymous ?? false,
        idempotencyKey,
      });

      // 命中幂等时返回已存在的问题，不重复入队
      if (created) {
        queue.enqueue(question.id);
      }

      return reply.code(created ? 201 : 200).send({ data: { question } });
    },
  );

  app.get('/api/questions/:id', { preHandler: guard }, async (request) => {
    const params = parseInput(questionParamsSchema, request.params);
    return { data: getQuestionDetail(db, request.user!.id, params.id) };
  });

  app.get('/api/questions/:id/answer', { preHandler: guard }, async (request) => {
    const params = parseInput(questionParamsSchema, request.params);
    return { data: { answer: getOwnerAnswer(db, request.user!.id, params.id) } };
  });

  app.post('/api/questions/:id/answer/regenerate', { preHandler: guard }, async (request, reply) => {
    const params = parseInput(questionParamsSchema, request.params);
    parseInput(emptyBodySchema, request.body ?? {});

    const row = requireRegenerableQuestion(db, request.user!.id, params.id);
    // 先构造响应再入队：任务会同步抢占状态，响应必须反映入队前的状态
    const question = loadOwnerQuestion(db, row, !row.isAnonymous);
    queue.enqueue(row.id);

    return reply.code(202).send({ data: { question } });
  });

  app.post('/api/questions/:id/answer/publish', { preHandler: guard }, async (request) => {
    const params = parseInput(questionParamsSchema, request.params);
    parseInput(emptyBodySchema, request.body ?? {});

    const answer = publishAnswer(db, { ownerUserId: request.user!.id, questionId: params.id });
    return { data: { answer } };
  });

  app.patch('/api/questions/:id/answer', { preHandler: guard }, async (request) => {
    const params = parseInput(questionParamsSchema, request.params);
    const input = parseInput(updateAnswerSchema, request.body);

    const answer = editAnswer(db, {
      ownerUserId: request.user!.id,
      questionId: params.id,
      content: input.content,
      publish: input.publish,
    });
    return { data: { answer } };
  });

  app.post('/api/questions/:id/answer/reject', { preHandler: guard }, async (request) => {
    const params = parseInput(questionParamsSchema, request.params);
    parseInput(emptyBodySchema, request.body ?? {});

    const answer = rejectAnswer(db, { ownerUserId: request.user!.id, questionId: params.id });
    return { data: { answer } };
  });
};
