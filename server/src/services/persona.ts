import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import {
  CONTEXT_MAX_MESSAGES,
  type AiProvider,
  buildCorrectionRequest,
  buildGuideRequest,
  buildPersonaRequest,
} from '../ai/provider.js';
import { AI_SCENE, type AiContextMessage, type AiRequest } from '../ai/types.js';
import type { Database } from '../db/client.js';
import {
  type Conversation,
  type Message,
  type MessageStatus,
  conversations,
  messages,
} from '../db/schema.js';
import { AppError, toAppError } from '../lib/errors.js';
import { newId, newRequestId } from '../lib/ids.js';

/** 对外会话对象：字段与接口契约严格一致 */
export interface SessionDto {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

/** 对外消息对象：字段与接口契约严格一致 */
export interface MessageDto {
  id: string;
  conversation_id: string;
  sender_type: 'user' | 'assistant';
  content: string;
  scene: string | null;
  status: MessageStatus;
  reply_to_message_id: string | null;
  request_id: string | null;
  created_at: string;
}

export interface PreparedTurn {
  session: SessionDto;
  userMessage: MessageDto;
  assistantMessage: MessageDto;
  aiRequest: AiRequest;
}

export interface PreparedAssistantTurn {
  session: SessionDto;
  /** A5 命中「已有 AI 消息」时为 null，表示本次不重复生成 */
  assistantMessage: MessageDto | null;
  aiRequest: AiRequest | null;
}

type MessageRow = Message & { rowid: number };

/** 故障注入标记（与 ai/mock 探测规则一致）：重新生成时统一剔除，保证重试走真实生成路径 */
const MOCK_MARKER_PATTERN = /\[\[mock:[a-z_]+\]\]/g;

export function stripMockMarkers(content: string): string {
  return content.replace(MOCK_MARKER_PATTERN, '');
}

const messageColumns = {
  ...getTableColumns(messages),
  // 同一毫秒内的多条消息靠 rowid 保证稳定顺序
  rowid: sql<number>`rowid`.as('rowid'),
};

export function toSessionDto(row: Conversation): SessionDto {
  return {
    id: row.id,
    title: row.title ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toMessageDto(row: Message): MessageDto {
  return {
    id: row.id,
    conversation_id: row.conversationId,
    sender_type: row.senderType,
    content: row.content,
    scene: row.scene ?? null,
    status: row.status,
    reply_to_message_id: row.replyToMessageId ?? null,
    request_id: row.requestId ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

function selectMessages(db: Database, conversationId: string, beforeRowid?: number): MessageRow[] {
  const where =
    beforeRowid === undefined
      ? eq(messages.conversationId, conversationId)
      : and(eq(messages.conversationId, conversationId), sql`rowid < ${beforeRowid}`);

  return db
    .select(messageColumns)
    .from(messages)
    .where(where)
    .orderBy(asc(messages.createdAt), asc(sql`rowid`))
    .all();
}

function findMessageRow(db: Database, id: string): MessageRow | undefined {
  return db.select(messageColumns).from(messages).where(eq(messages.id, id)).get();
}

function insertMessage(
  db: Database,
  values: {
    conversationId: string;
    senderType: 'user' | 'assistant';
    content: string;
    scene: string | null;
    status: MessageStatus;
    replyToMessageId?: string | null;
    requestId?: string | null;
  },
): MessageRow {
  const id = newId('msg');
  db.insert(messages)
    .values({
      id,
      conversationId: values.conversationId,
      senderType: values.senderType,
      content: values.content,
      scene: values.scene,
      status: values.status,
      replyToMessageId: values.replyToMessageId ?? null,
      requestId: values.requestId ?? null,
      createdAt: new Date(),
    })
    .run();

  const row = findMessageRow(db, id);
  if (!row) {
    throw new AppError('INTERNAL');
  }
  return row;
}

function touchSession(db: Database, sessionId: string): void {
  db.update(conversations)
    .set({ updatedAt: new Date() })
    .where(eq(conversations.id, sessionId))
    .run();
}

function reloadSession(db: Database, sessionId: string): SessionDto {
  const row = db.select().from(conversations).where(eq(conversations.id, sessionId)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '会话不存在');
  }
  return toSessionDto(row);
}

function createSessionRow(db: Database, ownerUserId: string): Conversation {
  const now = new Date();
  return db
    .insert(conversations)
    .values({ id: newId('conv'), ownerUserId, title: null, createdAt: now, updatedAt: now })
    .returning()
    .get();
}

/** 会话归属校验：不存在返回 NOT_FOUND，归属他人返回 FORBIDDEN */
export function requireSession(db: Database, ownerUserId: string, sessionId: string): Conversation {
  const row = db.select().from(conversations).where(eq(conversations.id, sessionId)).get();
  if (!row) {
    throw new AppError('NOT_FOUND', '会话不存在');
  }
  if (row.ownerUserId !== ownerUserId) {
    throw new AppError('FORBIDDEN');
  }
  return row;
}

/** 消息归属校验：不存在返回 NOT_FOUND，归属他人返回 FORBIDDEN */
export function requireMessage(db: Database, ownerUserId: string, messageId: string): MessageRow {
  const row = findMessageRow(db, messageId);
  if (!row) {
    throw new AppError('NOT_FOUND', '消息不存在');
  }

  const session = db
    .select()
    .from(conversations)
    .where(eq(conversations.id, row.conversationId))
    .get();
  if (!session || session.ownerUserId !== ownerUserId) {
    throw new AppError('FORBIDDEN');
  }
  return row;
}

export function createSession(db: Database, ownerUserId: string): SessionDto {
  return toSessionDto(createSessionRow(db, ownerUserId));
}

export function listSessions(db: Database, ownerUserId: string): SessionDto[] {
  return db
    .select()
    .from(conversations)
    .where(eq(conversations.ownerUserId, ownerUserId))
    .orderBy(desc(conversations.updatedAt), desc(sql`rowid`))
    .all()
    .map(toSessionDto);
}

/** session_id 省略时复用最近更新的会话，没有则自动创建 */
export function resolveSession(db: Database, ownerUserId: string, sessionId?: string): Conversation {
  if (sessionId !== undefined) {
    return requireSession(db, ownerUserId, sessionId);
  }

  const latest = db
    .select()
    .from(conversations)
    .where(eq(conversations.ownerUserId, ownerUserId))
    .orderBy(desc(conversations.updatedAt), desc(sql`rowid`))
    .get();

  return latest ?? createSessionRow(db, ownerUserId);
}

export function listMessages(db: Database, ownerUserId: string, sessionId: string): MessageDto[] {
  requireSession(db, ownerUserId, sessionId);
  return selectMessages(db, sessionId).map(toMessageDto);
}

/** 取指定位置之前的最近 20 条消息作为上下文，元素只保留角色与内容 */
export function buildContext(
  db: Database,
  conversationId: string,
  beforeRowid?: number,
): AiContextMessage[] {
  return selectMessages(db, conversationId, beforeRowid)
    .slice(-CONTEXT_MAX_MESSAGES)
    .map((row) => ({
      role: row.senderType === 'user' ? 'user' : 'assistant',
      content: row.content,
    }));
}

/** 箱主最近一条会话的最近 20 条消息，作为 A4 回答生成的上下文；没有会话时返回空数组 */
export function buildOwnerContext(db: Database, ownerUserId: string): AiContextMessage[] {
  const latest = db
    .select()
    .from(conversations)
    .where(eq(conversations.ownerUserId, ownerUserId))
    .orderBy(desc(conversations.updatedAt), desc(sql`rowid`))
    .get();

  return latest ? buildContext(db, latest.id) : [];
}

/** A1 / A3 判定：以 ? 或 ？ 结尾视为提问，否则为自由聊天 */
export function detectScene(message: string): typeof AI_SCENE.PERSONA_QUESTION | typeof AI_SCENE.PERSONA_CHAT {
  const trimmed = message.trim();
  return trimmed.endsWith('?') || trimmed.endsWith('？')
    ? AI_SCENE.PERSONA_QUESTION
    : AI_SCENE.PERSONA_CHAT;
}

/** 生成成功：写入内容并置为 success */
export function completeAssistantMessage(db: Database, messageId: string, content: string): MessageDto {
  const row = db
    .update(messages)
    .set({ content, status: 'success' })
    .where(eq(messages.id, messageId))
    .returning()
    .get();
  if (!row) {
    throw new AppError('NOT_FOUND', '消息不存在');
  }
  return toMessageDto(row);
}

/** 生成失败：置为 failed 并保留已生成的片段内容 */
export function failAssistantMessage(db: Database, messageId: string, partial: string): MessageDto {
  const row = db
    .update(messages)
    .set({ content: partial, status: 'failed' })
    .where(eq(messages.id, messageId))
    .returning()
    .get();
  if (!row) {
    throw new AppError('NOT_FOUND', '消息不存在');
  }
  return toMessageDto(row);
}

/** 非流式生成：失败时把 AI 消息标记为 failed 后向上抛出统一错误 */
export async function generateAssistantReply(
  db: Database,
  provider: AiProvider,
  prepared: PreparedAssistantTurn,
): Promise<MessageDto> {
  if (!prepared.assistantMessage || !prepared.aiRequest) {
    throw new AppError('INTERNAL');
  }

  try {
    const response = await provider.generate(prepared.aiRequest);
    return completeAssistantMessage(db, prepared.assistantMessage.id, response.content);
  } catch (error) {
    failAssistantMessage(db, prepared.assistantMessage.id, '');
    throw toAppError(error);
  }
}

/**
 * 准备一次对话：用户消息先落库（success），AI 消息以 generating 落库。
 * better-sqlite3 为同步驱动，本函数内的连续写入不会被其他请求打断。
 */
export function prepareChat(
  db: Database,
  input: { ownerUserId: string; sessionId?: string; message: string },
): PreparedTurn {
  const session = resolveSession(db, input.ownerUserId, input.sessionId);
  const scene = detectScene(input.message);

  const userRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'user',
    content: input.message,
    scene,
    status: 'success',
  });

  const assistantRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'assistant',
    content: '',
    scene,
    status: 'generating',
    requestId: newRequestId(),
  });

  touchSession(db, session.id);

  const aiRequest = buildPersonaRequest(scene, {
    requestId: assistantRow.requestId!,
    ownerUserId: input.ownerUserId,
    sessionId: session.id,
    message: input.message,
    context: buildContext(db, session.id, userRow.rowid),
  });

  return {
    session: reloadSession(db, session.id),
    userMessage: toMessageDto(userRow),
    assistantMessage: toMessageDto(assistantRow),
    aiRequest,
  };
}

/** 沿 reply_to_message_id 回溯到被纠正/被重新生成的原始 AI 消息 */
function resolveRootMessage(db: Database, row: MessageRow): MessageRow {
  let current = row;
  for (let depth = 0; depth < 20; depth += 1) {
    if (!current.replyToMessageId) return current;
    const parent = findMessageRow(db, current.replyToMessageId);
    if (!parent || parent.conversationId !== current.conversationId) return current;
    current = parent;
  }
  return current;
}

function findPrecedingUserMessage(
  db: Database,
  conversationId: string,
  beforeRowid: number,
): MessageRow | undefined {
  const rows = selectMessages(db, conversationId, beforeRowid);
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row && row.senderType === 'user') return row;
  }
  return undefined;
}

/**
 * A2 纠正：校验目标消息归属后新增用户纠正消息与 AI 消息，
 * 新 AI 消息通过 reply_to_message_id 关联被纠正的消息，原消息内容与状态不变。
 */
export function prepareCorrection(
  db: Database,
  input: { ownerUserId: string; sessionId?: string; messageId: string; correction: string },
): PreparedTurn {
  const target = requireMessage(db, input.ownerUserId, input.messageId);
  if (target.senderType !== 'assistant') {
    throw new AppError('VALIDATION_ERROR', '只能对 AI 消息提交纠正');
  }
  if (input.sessionId !== undefined && input.sessionId !== target.conversationId) {
    throw new AppError('VALIDATION_ERROR', '消息不属于该会话');
  }

  const session = requireSession(db, input.ownerUserId, target.conversationId);
  const root = resolveRootMessage(db, target);
  const originalQuestion = findPrecedingUserMessage(db, session.id, root.rowid)?.content ?? '';

  const userRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'user',
    content: input.correction,
    scene: AI_SCENE.PERSONA_CORRECTION,
    status: 'success',
  });

  const assistantRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'assistant',
    content: '',
    scene: AI_SCENE.PERSONA_CORRECTION,
    status: 'generating',
    replyToMessageId: target.id,
    requestId: newRequestId(),
  });

  touchSession(db, session.id);

  const aiRequest = buildCorrectionRequest({
    requestId: assistantRow.requestId!,
    ownerUserId: input.ownerUserId,
    sessionId: session.id,
    originalQuestion,
    originalAnswer: root.content,
    correction: input.correction,
    context: buildContext(db, session.id, userRow.rowid),
  });

  return {
    session: reloadSession(db, session.id),
    userMessage: toMessageDto(userRow),
    assistantMessage: toMessageDto(assistantRow),
    aiRequest,
  };
}

/**
 * 重新生成：针对某条 AI 消息（success / failed 均可）新增一条 AI 消息，
 * reply_to_message_id 指向被重新生成的消息，历史版本全部保留。
 */
export function prepareRegenerate(
  db: Database,
  input: { ownerUserId: string; messageId: string },
): PreparedAssistantTurn {
  const target = requireMessage(db, input.ownerUserId, input.messageId);
  if (target.senderType !== 'assistant') {
    throw new AppError('VALIDATION_ERROR', '只能对 AI 消息重新生成');
  }

  const session = requireSession(db, input.ownerUserId, target.conversationId);
  const root = resolveRootMessage(db, target);
  const trigger = findPrecedingUserMessage(db, session.id, target.rowid);
  const scene = target.scene ?? AI_SCENE.PERSONA_CHAT;
  const requestId = newRequestId();

  const needsTrigger = scene !== AI_SCENE.PERSONA_CORRECTION && scene !== AI_SCENE.PERSONA_GUIDE;
  if (needsTrigger && !trigger) {
    throw new AppError('AI_CONTEXT_UNAVAILABLE', '无法还原该消息对应的提问');
  }

  // 重试必须走真实生成路径：剔除原始输入里的故障注入标记，其余内容保持不变；
  // 剔除后为空时按原有校验规则拒绝（VALIDATION_ERROR），且不落库新消息
  const triggerContent = stripMockMarkers(trigger?.content ?? '');
  if (scene !== AI_SCENE.PERSONA_GUIDE && triggerContent.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', '消息不能为空');
  }

  const assistantRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'assistant',
    content: '',
    scene,
    status: 'generating',
    replyToMessageId: target.id,
    requestId,
  });

  touchSession(db, session.id);

  const context = buildContext(db, session.id, target.rowid).map((item) => ({
    ...item,
    content: stripMockMarkers(item.content),
  }));
  let aiRequest: AiRequest;

  if (scene === AI_SCENE.PERSONA_CORRECTION) {
    const originalQuestion = stripMockMarkers(
      findPrecedingUserMessage(db, session.id, root.rowid)?.content ?? '',
    );
    aiRequest = buildCorrectionRequest({
      requestId,
      ownerUserId: input.ownerUserId,
      sessionId: session.id,
      originalQuestion,
      originalAnswer: stripMockMarkers(root.content),
      correction: triggerContent,
      context,
    });
  } else if (scene === AI_SCENE.PERSONA_GUIDE) {
    aiRequest = buildGuideRequest({
      requestId,
      ownerUserId: input.ownerUserId,
      sessionId: session.id,
      stage: 'opening',
      trigger: 'regenerate',
      context,
    });
  } else {
    aiRequest = buildPersonaRequest(
      scene === AI_SCENE.PERSONA_QUESTION ? AI_SCENE.PERSONA_QUESTION : AI_SCENE.PERSONA_CHAT,
      {
        requestId,
        ownerUserId: input.ownerUserId,
        sessionId: session.id,
        message: triggerContent,
        context,
      },
    );
  }

  return {
    session: reloadSession(db, session.id),
    assistantMessage: toMessageDto(assistantRow),
    aiRequest,
  };
}

/** A5 主动引导：会话已有 AI 消息时不重复生成 */
export function prepareGuide(
  db: Database,
  input: { ownerUserId: string; sessionId?: string },
): PreparedAssistantTurn {
  const session = resolveSession(db, input.ownerUserId, input.sessionId);

  const existing = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.conversationId, session.id), eq(messages.senderType, 'assistant')))
    .get();

  if (existing) {
    return { session: toSessionDto(session), assistantMessage: null, aiRequest: null };
  }

  const assistantRow = insertMessage(db, {
    conversationId: session.id,
    senderType: 'assistant',
    content: '',
    scene: AI_SCENE.PERSONA_GUIDE,
    status: 'generating',
    requestId: newRequestId(),
  });

  touchSession(db, session.id);

  const aiRequest = buildGuideRequest({
    requestId: assistantRow.requestId!,
    ownerUserId: input.ownerUserId,
    sessionId: session.id,
    stage: 'opening',
    trigger: 'first_entry',
    context: buildContext(db, session.id, assistantRow.rowid),
  });

  return {
    session: reloadSession(db, session.id),
    assistantMessage: toMessageDto(assistantRow),
    aiRequest,
  };
}
