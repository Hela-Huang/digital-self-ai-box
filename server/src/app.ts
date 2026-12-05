import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type AiProvider, createAiProvider } from './ai/index.js';
import { config as defaultConfig, type AppConfig } from './config.js';
import { type DatabaseConnection, createDatabase } from './db/client.js';
import { createAuthHooks } from './hooks/auth.js';
import { generateAnswer } from './jobs/generate-answer.js';
import { JobQueue } from './jobs/queue.js';
import { AppError, buildErrorBody, toAppError } from './lib/errors.js';
import { newRequestId } from './lib/ids.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { personaRoutes } from './routes/persona.js';
import { publicRoutes } from './routes/public.js';
import { questionsRoutes } from './routes/questions.js';
import { usersRoutes } from './routes/users.js';

export interface BuildAppOptions {
  config?: AppConfig;
  /** 传入已有连接时（例如测试），app 关闭不会关闭该连接 */
  connection?: DatabaseConnection;
  logger?: boolean;
  /** 传入已有算法实现时（例如测试注入故障），不按配置创建 */
  aiProvider?: AiProvider;
}

function errorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply): void {
  const appError = toAppError(error);

  // 仅服务端日志记录原始异常，响应体不暴露堆栈与内部信息
  if (appError.statusCode >= 500) {
    request.log.error({ err: error, request_id: request.id }, '未预期异常');
  }

  reply.header('X-Request-Id', request.id);
  void reply.code(appError.statusCode).send(buildErrorBody(appError, request.id));
}

function notFoundHandler(request: FastifyRequest, reply: FastifyReply): void {
  const appError = new AppError('NOT_FOUND', '接口不存在');
  reply.header('X-Request-Id', request.id);
  void reply.code(appError.statusCode).send(buildErrorBody(appError, request.id));
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const appConfig = options.config ?? defaultConfig;
  const connection = options.connection ?? createDatabase(appConfig.databasePath);
  const ownsConnection = options.connection === undefined;

  const app = Fastify({
    logger: options.logger ?? true,
    // 客户端透传 X-Request-Id 时沿用，否则由服务端生成
    requestIdHeader: 'x-request-id',
    genReqId: () => newRequestId(),
    // 只信任本机与内网来源的代理（同 compose 网络内的 nginx），避免任意外部请求伪造 X-Forwarded-For 绕过限流
    trustProxy: appConfig.trustProxy ? ['loopback', 'linklocal', 'uniquelocal'] : false,
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  await app.register(cors, {
    origin: appConfig.corsOrigin.length > 0 ? appConfig.corsOrigin : false,
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });

  await app.register(cookie);

  // 限流按路由启用：登录与注册各自独立阈值与计数分组
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError('RATE_LIMITED', `请求过于频繁，请在 ${context.after} 后重试`, {
        details: { max: context.max, retry_after_ms: context.ttl },
      }),
  });

  app.decorateRequest('user', null);
  const auth = createAuthHooks({ db: connection.db, jwtSecret: appConfig.jwtSecret });
  app.decorate('requireAuth', auth.requireAuth);
  app.decorate('requireAdmin', auth.requireAdmin);
  app.decorate('requireActiveUser', auth.requireActiveUser);

  const provider = options.aiProvider ?? createAiProvider({ db: connection.db, config: appConfig });

  const queue = new JobQueue({
    concurrency: appConfig.jobConcurrency,
    run: (questionId) =>
      generateAnswer(
        {
          db: connection.db,
          provider,
          logError: (payload, message) => app.log.error(payload, message),
        },
        questionId,
      ),
    onError: (error, questionId) => {
      app.log.error({ err: error, question_id: questionId }, '回答生成任务异常退出');
    },
  });
  app.decorate('jobQueue', queue);

  await app.register(healthRoutes, { db: connection.db });
  await app.register(authRoutes, { db: connection.db, config: appConfig });
  await app.register(usersRoutes, { db: connection.db });
  await app.register(publicRoutes, { db: connection.db });
  await app.register(personaRoutes, { db: connection.db, config: appConfig, provider });
  await app.register(questionsRoutes, { db: connection.db, config: appConfig, queue });
  await app.register(adminRoutes, { db: connection.db });

  if (ownsConnection) {
    app.addHook('onClose', async () => {
      connection.close();
    });
  }

  return app;
}
