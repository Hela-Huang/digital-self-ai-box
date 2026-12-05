import { AppError, type ErrorCode } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import {
  AI_SCENE,
  type AiContextMessage,
  type AiRequest,
  type AiResponse,
  type AiScene,
  type InboxQuestionRequest,
  type PersonaChatRequest,
  type PersonaCorrectionRequest,
  type PersonaGuideRequest,
  type PersonaQuestionRequest,
} from './types.js';

/** 流式回调事件：当前只有增量文本，真实算法协议确定后可扩展 */
export interface AiStreamEvent {
  type: 'delta';
  text: string;
}

export type AiStreamListener = (event: AiStreamEvent) => void;

/** 算法适配层唯一接口：业务代码禁止直连算法服务 */
export interface AiProvider {
  generate(request: AiRequest): Promise<AiResponse>;
  stream(request: AiRequest, onEvent: AiStreamListener): Promise<AiResponse>;
}

/** 上下文约束：最近 20 条、单条 2000 字、总量 8000 字，超长截断而不是报错 */
export const CONTEXT_MAX_MESSAGES = 20;
export const CONTEXT_ITEM_MAX_LENGTH = 2000;
export const CONTEXT_MAX_TOTAL_LENGTH = 8000;

/** 流式分段大小（字符数，按码点切分，避免拆开代理对） */
export const CHUNK_MIN_LENGTH = 12;
export const CHUNK_MAX_LENGTH = 20;

function isContextMessage(value: unknown): value is AiContextMessage {
  if (typeof value !== 'object' || value === null) return false;
  const { role, content } = value as Record<string, unknown>;
  return (role === 'user' || role === 'assistant') && typeof content === 'string';
}

/**
 * 上下文归一化：丢弃非法元素、单条截断、总量超限时从最旧开始丢弃。
 * 上下文缺失或结构非法时抛 AI_CONTEXT_UNAVAILABLE，便于与生成失败区分。
 */
export function normalizeContext(context: unknown): AiContextMessage[] {
  if (!Array.isArray(context)) {
    throw new AppError('AI_CONTEXT_UNAVAILABLE');
  }

  const items = context
    .filter(isContextMessage)
    .map((item) => ({ role: item.role, content: item.content.slice(0, CONTEXT_ITEM_MAX_LENGTH) }))
    .slice(-CONTEXT_MAX_MESSAGES);

  let total = items.reduce((sum, item) => sum + item.content.length, 0);
  while (total > CONTEXT_MAX_TOTAL_LENGTH && items.length > 1) {
    const dropped = items.shift();
    total -= dropped?.content.length ?? 0;
  }

  return items;
}

/**
 * 按 12–20 字切分文本：按码点切分避免拆开代理对，段数在「每段不超过上限」
 * 与「每段不少于下限」之间取可行值，再均分余数。短于下限的内容整体作为一段。
 */
export function chunkText(
  text: string,
  minLength: number = CHUNK_MIN_LENGTH,
  maxLength: number = CHUNK_MAX_LENGTH,
): string[] {
  const points = Array.from(text);
  const total = points.length;
  if (total === 0) return [];
  if (total <= maxLength) return [text];

  const count = Math.max(1, Math.min(Math.ceil(total / maxLength), Math.floor(total / minLength)));
  const base = Math.floor(total / count);
  const remainder = total % count;

  const chunks: string[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const size = base + (index < remainder ? 1 : 0);
    chunks.push(points.slice(cursor, cursor + size).join(''));
    cursor += size;
  }

  return chunks;
}

/** 生成成功响应；内容为空统一按 AI_EMPTY_OUTPUT 处理 */
export function successResponse(
  request: AiRequest,
  content: string,
  override: { messageId?: string; scene?: AiScene } = {},
): AiResponse {
  if (content.trim().length === 0) {
    throw new AppError('AI_EMPTY_OUTPUT');
  }

  return {
    request_id: request.request_id,
    message_id: override.messageId ?? newId('msg'),
    scene: override.scene ?? request.scene,
    content,
    status: 'success',
    error: null,
  };
}

/** 算法服务返回的错误码 → 统一错误码；未知错误码一律降级为 AI_SERVICE_ERROR */
const ALGORITHM_ERROR_CODES: Record<string, ErrorCode> = {
  TIMEOUT: 'AI_TIMEOUT',
  AI_TIMEOUT: 'AI_TIMEOUT',
  MODEL_ERROR: 'AI_SERVICE_ERROR',
  SERVICE_ERROR: 'AI_SERVICE_ERROR',
  INTERNAL_ERROR: 'AI_SERVICE_ERROR',
  AI_SERVICE_ERROR: 'AI_SERVICE_ERROR',
  EMPTY_OUTPUT: 'AI_EMPTY_OUTPUT',
  EMPTY_CONTENT: 'AI_EMPTY_OUTPUT',
  AI_EMPTY_OUTPUT: 'AI_EMPTY_OUTPUT',
  CONTEXT_UNAVAILABLE: 'AI_CONTEXT_UNAVAILABLE',
  AI_CONTEXT_UNAVAILABLE: 'AI_CONTEXT_UNAVAILABLE',
  INVALID_INPUT: 'VALIDATION_ERROR',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
};

export function mapAlgorithmErrorCode(code: string | undefined | null): ErrorCode {
  if (typeof code !== 'string') return 'AI_SERVICE_ERROR';
  return ALGORITHM_ERROR_CODES[code.trim().toUpperCase()] ?? 'AI_SERVICE_ERROR';
}

export function algorithmError(code: string | undefined | null, message?: string): AppError {
  const mapped = mapAlgorithmErrorCode(code);
  return new AppError(mapped, message);
}

export interface PersonaMessageInput {
  requestId: string;
  ownerUserId: string;
  sessionId?: string;
  message: string;
  context: AiContextMessage[];
}

export interface CorrectionInput {
  requestId: string;
  ownerUserId: string;
  sessionId?: string;
  originalQuestion: string;
  originalAnswer: string;
  correction: string;
  context: AiContextMessage[];
}

export interface InboxQuestionInput {
  requestId: string;
  /** 箱主用户 ID：写入 owner_user_id，绝不取提问者 */
  ownerUserId: string;
  questionId: string;
  message: string;
  askerUserId?: string;
  isAnonymous?: boolean;
  context: AiContextMessage[];
}

export interface GuideInput {
  requestId: string;
  ownerUserId: string;
  sessionId?: string;
  stage?: string;
  trigger: string;
  context: AiContextMessage[];
}

/** A1 / A3：按场景组装请求 */
export function buildPersonaRequest(
  scene: typeof AI_SCENE.PERSONA_QUESTION | typeof AI_SCENE.PERSONA_CHAT,
  input: PersonaMessageInput,
): PersonaQuestionRequest | PersonaChatRequest {
  return {
    request_id: input.requestId,
    scene,
    owner_user_id: input.ownerUserId,
    session_id: input.sessionId,
    message: input.message,
    context: input.context,
  };
}

/** A2：纠正请求 */
export function buildCorrectionRequest(input: CorrectionInput): PersonaCorrectionRequest {
  return {
    request_id: input.requestId,
    scene: AI_SCENE.PERSONA_CORRECTION,
    owner_user_id: input.ownerUserId,
    session_id: input.sessionId,
    original_question: input.originalQuestion,
    original_answer: input.originalAnswer,
    correction: input.correction,
    context: input.context,
  };
}

/** A4：他人提问。owner_user_id 恒为箱主，提问者只出现在 asker_user_id */
export function buildInboxQuestionRequest(input: InboxQuestionInput): InboxQuestionRequest {
  return {
    request_id: input.requestId,
    scene: AI_SCENE.INBOX_QUESTION,
    owner_user_id: input.ownerUserId,
    question_id: input.questionId,
    message: input.message,
    asker_user_id: input.askerUserId,
    is_anonymous: input.isAnonymous,
    context: input.context,
  };
}

/** A5：主动引导 */
export function buildGuideRequest(input: GuideInput): PersonaGuideRequest {
  return {
    request_id: input.requestId,
    scene: AI_SCENE.PERSONA_GUIDE,
    owner_user_id: input.ownerUserId,
    session_id: input.sessionId,
    stage: input.stage,
    trigger: input.trigger,
    context: input.context,
  };
}

/**
 * 统一请求 → 算法服务报文：公共字段 + 各场景专属字段。
 * 上下文在此统一归一化（截断/丢弃），保证不会因超长直接失败。
 */
export function toWirePayload(request: AiRequest): Record<string, unknown> {
  const base = {
    request_id: request.request_id,
    scene: request.scene,
    owner_user_id: request.owner_user_id,
    context: normalizeContext(request.context),
  };
  const session = request.session_id === undefined ? {} : { session_id: request.session_id };

  switch (request.scene) {
    case AI_SCENE.PERSONA_QUESTION:
    case AI_SCENE.PERSONA_CHAT:
      return { ...base, ...session, message: request.message };
    case AI_SCENE.PERSONA_CORRECTION:
      return {
        ...base,
        ...session,
        original_question: request.original_question,
        original_answer: request.original_answer,
        correction: request.correction,
      };
    case AI_SCENE.INBOX_QUESTION:
      return {
        ...base,
        question_id: request.question_id,
        message: request.message,
        asker_user_id: request.asker_user_id,
        is_anonymous: request.is_anonymous,
      };
    case AI_SCENE.PERSONA_GUIDE:
      return { ...base, ...session, stage: request.stage, trigger: request.trigger };
  }
}
