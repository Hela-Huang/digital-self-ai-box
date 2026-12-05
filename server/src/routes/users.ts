import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../db/client.js';
import { updateProfileSchema } from '../lib/schemas.js';
import { parseInput } from '../lib/validation.js';
import { toPublicUser, updateUserProfile } from '../services/users.js';

interface UsersRoutesOptions {
  db: Database;
}

export const usersRoutes: FastifyPluginAsync<UsersRoutesOptions> = async (app, options) => {
  app.get('/api/users/me', { preHandler: [app.requireAuth] }, async (request) => {
    return { data: { user: request.user } };
  });

  app.patch(
    '/api/users/me',
    { preHandler: [app.requireAuth, app.requireActiveUser] },
    async (request) => {
      const input = parseInput(updateProfileSchema, request.body ?? {});
      // requireAuth 已保证 request.user 非空
      const updated = updateUserProfile(options.db, request.user!.id, {
        nickname: input.nickname,
        // 空串视为清空
        avatar: input.avatar === undefined ? undefined : input.avatar === '' ? null : input.avatar,
        bio: input.bio === undefined ? undefined : input.bio === '' ? null : input.bio,
      });

      return { data: { user: toPublicUser(updated!) } };
    },
  );
};
