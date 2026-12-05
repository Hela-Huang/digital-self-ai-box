import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../db/client.js';
import {
  adminIdParamsSchema,
  adminInvitationStatusSchema,
  adminListQuerySchema,
  adminPageQuerySchema,
  adminUserStatusSchema,
  createAdminInvitationsSchema,
} from '../lib/schemas.js';
import { parseInput } from '../lib/validation.js';
import {
  createAdminInvitations,
  deleteAdminAnswer,
  deleteAdminQuestion,
  listAdminAnswers,
  listAdminInvitations,
  listAdminLogs,
  listAdminQuestions,
  listAdminUsers,
  updateAdminInvitationStatus,
  updateAdminUserStatus,
} from '../services/admin.js';

interface AdminRoutesOptions {
  db: Database;
}

/**
 * 运营管理后台接口：统一挂在 /api/admin/*，
 * 每个路由都强制 requireAuth + requireAdmin，鉴权在后端完成，不依赖前端。
 */
export const adminRoutes: FastifyPluginAsync<AdminRoutesOptions> = async (app, options) => {
  const { db } = options;
  const guard = [app.requireAuth, app.requireAdmin];

  app.get('/api/admin/users', { preHandler: guard }, async (request) => {
    const query = parseInput(adminListQuerySchema, request.query);
    return { data: listAdminUsers(db, { page: query.page, pageSize: query.page_size, q: query.q }) };
  });

  app.patch('/api/admin/users/:id', { preHandler: guard }, async (request) => {
    const params = parseInput(adminIdParamsSchema, request.params);
    const input = parseInput(adminUserStatusSchema, request.body);

    const user = updateAdminUserStatus(db, {
      adminUserId: request.user!.id,
      targetUserId: params.id,
      status: input.status,
    });
    return { data: { user } };
  });

  app.get('/api/admin/questions', { preHandler: guard }, async (request) => {
    const query = parseInput(adminListQuerySchema, request.query);
    return { data: listAdminQuestions(db, { page: query.page, pageSize: query.page_size, q: query.q }) };
  });

  app.delete('/api/admin/questions/:id', { preHandler: guard }, async (request) => {
    const params = parseInput(adminIdParamsSchema, request.params);

    const question = deleteAdminQuestion(db, {
      adminUserId: request.user!.id,
      questionId: params.id,
    });
    return { data: { question } };
  });

  app.get('/api/admin/answers', { preHandler: guard }, async (request) => {
    const query = parseInput(adminListQuerySchema, request.query);
    return { data: listAdminAnswers(db, { page: query.page, pageSize: query.page_size, q: query.q }) };
  });

  app.delete('/api/admin/answers/:id', { preHandler: guard }, async (request) => {
    const params = parseInput(adminIdParamsSchema, request.params);

    const answer = deleteAdminAnswer(db, {
      adminUserId: request.user!.id,
      answerId: params.id,
    });
    return { data: { answer } };
  });

  app.get('/api/admin/invitations', { preHandler: guard }, async (request) => {
    const query = parseInput(adminPageQuerySchema, request.query);
    return { data: listAdminInvitations(db, { page: query.page, pageSize: query.page_size }) };
  });

  app.post('/api/admin/invitations', { preHandler: guard }, async (request, reply) => {
    const input = parseInput(createAdminInvitationsSchema, request.body ?? {});

    // 明文邀请码只出现在这一次响应里，数据库仅保存哈希
    const invitations = createAdminInvitations(db, {
      adminUserId: request.user!.id,
      count: input.count,
      expiresAt: input.expires_at ? new Date(input.expires_at) : null,
    });
    return reply.code(201).send({ data: { invitations } });
  });

  app.patch('/api/admin/invitations/:id', { preHandler: guard }, async (request) => {
    const params = parseInput(adminIdParamsSchema, request.params);
    const input = parseInput(adminInvitationStatusSchema, request.body);

    const invitation = updateAdminInvitationStatus(db, {
      adminUserId: request.user!.id,
      invitationId: params.id,
      status: input.status,
    });
    return { data: { invitation } };
  });

  app.get('/api/admin/logs', { preHandler: guard }, async (request) => {
    const query = parseInput(adminPageQuerySchema, request.query);
    return { data: listAdminLogs(db, { page: query.page, pageSize: query.page_size }) };
  });
};
