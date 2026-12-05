import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AiProvider } from '../ai/provider.js';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/client.js';
import { toAppError } from '../lib/errors.js';
import {
  chatSchema,
  correctionSchema,
  emptyBodySchema,
  guideSchema,
  messageParamsSchema,
  sessionParamsSchema,
} from '../lib/schemas.js';
import { parseInput } from '../lib/validation.js';
import {
  type PreparedTurn,
  completeAssistantMessage,
  createSession,
  failAssistantMessage,
  generateAssistantReply,
  listMessages,
  listSessions,
  prepareChat,
  prepareCorrection,
  prepareGuide,
  prepareRegenerate,
} from '../services/persona.js';

interface PersonaRoutesOptions {
  db: Database;
  config: AppConfig;
  provider: AiProvider;
}

interface StreamTurnOptions {
  request: FastifyRequest;
  reply: FastifyReply;
  db: Database;
  provider: AiProvider;
  prepared: PreparedTurn;
}

/**
 * SSE 输出：meta → 若干 delta → done；出错时发 error 后结束流。
 * 客户端断开时把 AI 消息置为 failed 并保留已生成片段。
 */
async function streamAssistantReply(options: StreamTurnOptions): Promise<void> {
  const { request, reply, db, provider, prepared } = options;
  const raw = reply.raw;
  const messageId = prepared.assistantMessage.id;
  const requestId = prepared.assistantMessage.request_id ?? request.id;

  reply.hijack();
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-request-id': request.id,
  });

  let finished = false;
  let closed = false;
  let partial = '';

  function emit(event: string, data: unknown): void {
    if (closed || raw.writableEnded || raw.destroyed) return;
    raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  raw.on('close', () => {
    closed = true;
    if (finished) return;
    finished = true;
    failAssistantMessage(db, messageId, partial);
  });

  emit('meta', {
    message_id: messageId,
    user_message_id: prepared.userMessage.id,
    session_id: prepared.session.id,
    request_id: requestId,
    scene: prepared.assistantMessage.scene,
  });

  try {
    const response = await provider.stream(prepared.aiRequest, (event) => {
      if (event.type !== 'delta') return;
      partial += event.text;
      emit('delta', { text: event.text });
    });

    if (finished) return;
    finished = true;
    const message = completeAssistantMessage(db, messageId, response.content);
    emit('done', { message_id: message.id, status: message.status, message });
    raw.end();
  } catch (error) {
    if (finished) return;
    finished = true;
    const appError = toAppError(error);
    failAssistantMessage(db, messageId, partial);
    emit('error', { code: appError.code, message: appError.message, request_id: requestId });
    raw.end();
  }
}

export const personaRoutes: FastifyPluginAsync<PersonaRoutesOptions> = async (app, options) => {
  const { db, config, provider } = options;
  const guard = [app.requireAuth, app.requireActiveUser];

  const chatLimit = {
    max: config.rateLimitChatMax,
    timeWindow: config.rateLimitChatWindowMs,
    groupId: 'persona:chat',
  };
  const correctionLimit = {
    max: config.rateLimitCorrectionMax,
    timeWindow: config.rateLimitCorrectionWindowMs,
    groupId: 'persona:correction',
  };
  const regenerateLimit = {
    max: config.rateLimitRegenerateMax,
    timeWindow: config.rateLimitRegenerateWindowMs,
    groupId: 'persona:regenerate',
  };
  const guideLimit = {
    max: config.rateLimitGuideMax,
    timeWindow: config.rateLimitGuideWindowMs,
    groupId: 'persona:guide',
  };

  app.post('/api/persona/sessions', { preHandler: guard }, async (request, reply) => {
    parseInput(emptyBodySchema, request.body ?? {});
    const session = createSession(db, request.user!.id);
    return reply.code(201).send({ data: { session } });
  });

  app.get('/api/persona/sessions', { preHandler: guard }, async (request) => {
    return { data: { sessions: listSessions(db, request.user!.id) } };
  });

  app.get('/api/persona/sessions/:id/messages', { preHandler: guard }, async (request) => {
    const params = parseInput(sessionParamsSchema, request.params);
    return { data: { messages: listMessages(db, request.user!.id, params.id) } };
  });

  app.post(
    '/api/persona/chat',
    { preHandler: guard, config: { rateLimit: chatLimit } },
    async (request, reply) => {
      const input = parseInput(chatSchema, request.body);
      const prepared = prepareChat(db, {
        ownerUserId: request.user!.id,
        sessionId: input.session_id,
        message: input.message,
      });
      await streamAssistantReply({ request, reply, db, provider, prepared });
    },
  );

  app.post(
    '/api/persona/chat/sync',
    { preHandler: guard, config: { rateLimit: chatLimit } },
    async (request, reply) => {
      const input = parseInput(chatSchema, request.body);
      const prepared = prepareChat(db, {
        ownerUserId: request.user!.id,
        sessionId: input.session_id,
        message: input.message,
      });
      const assistantMessage = await generateAssistantReply(db, provider, prepared);
      return reply.send({
        data: { user_message: prepared.userMessage, assistant_message: assistantMessage },
      });
    },
  );

  app.post(
    '/api/persona/correction',
    { preHandler: guard, config: { rateLimit: correctionLimit } },
    async (request, reply) => {
      const input = parseInput(correctionSchema, request.body);
      const prepared = prepareCorrection(db, {
        ownerUserId: request.user!.id,
        sessionId: input.session_id,
        messageId: input.message_id,
        correction: input.correction,
      });
      await streamAssistantReply({ request, reply, db, provider, prepared });
    },
  );

  app.post(
    '/api/persona/messages/:id/regenerate',
    { preHandler: guard, config: { rateLimit: regenerateLimit } },
    async (request, reply) => {
      const params = parseInput(messageParamsSchema, request.params);
      parseInput(emptyBodySchema, request.body ?? {});
      const prepared = prepareRegenerate(db, {
        ownerUserId: request.user!.id,
        messageId: params.id,
      });
      const assistantMessage = await generateAssistantReply(db, provider, prepared);
      return reply.code(201).send({ data: { assistant_message: assistantMessage } });
    },
  );

  app.post(
    '/api/persona/guide',
    { preHandler: guard, config: { rateLimit: guideLimit } },
    async (request, reply) => {
      const input = parseInput(guideSchema, request.body ?? {});
      const prepared = prepareGuide(db, {
        ownerUserId: request.user!.id,
        sessionId: input.session_id,
      });
      if (!prepared.assistantMessage) {
        return reply.send({ data: { assistant_message: null } });
      }

      const assistantMessage = await generateAssistantReply(db, provider, prepared);
      return reply.send({ data: { assistant_message: assistantMessage } });
    },
  );
};
