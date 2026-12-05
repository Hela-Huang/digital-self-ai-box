import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../db/client.js';
import { checkDatabase } from '../db/health.js';

interface HealthPluginOptions {
  db: Database;
}

export const healthRoutes: FastifyPluginAsync<HealthPluginOptions> = async (app, options) => {
  app.get('/api/health', async (_request, reply) => {
    const { connected, latencyMs, error } = checkDatabase(options.db);

    return reply.code(connected ? 200 : 503).send({
      data: {
        status: connected ? 'ok' : 'error',
        database: {
          connected,
          latency_ms: latencyMs,
          error,
        },
        uptime_s: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });
};
