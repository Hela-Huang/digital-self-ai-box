import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../db/client.js';
import { publicAnswersQuerySchema, publicUsernameParamsSchema } from '../lib/schemas.js';
import { parseInput } from '../lib/validation.js';
import { getPublicProfile, listPublicAnswers } from '../services/public.js';

interface PublicRoutesOptions {
  db: Database;
}

/** 公开接口：无需登录，只读已发布内容，与私有接口物理分路由前缀 */
export const publicRoutes: FastifyPluginAsync<PublicRoutesOptions> = async (app, options) => {
  const { db } = options;

  app.get('/api/public/users/:username', async (request) => {
    const params = parseInput(publicUsernameParamsSchema, request.params);
    return { data: { profile: getPublicProfile(db, params.username) } };
  });

  app.get('/api/public/users/:username/answers', async (request) => {
    const params = parseInput(publicUsernameParamsSchema, request.params);
    const query = parseInput(publicAnswersQuerySchema, request.query);
    return { data: listPublicAnswers(db, params.username, query.page, query.page_size) };
  });
};
