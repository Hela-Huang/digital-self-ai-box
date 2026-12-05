/**
 * 分身培养会话与消息接口。
 * 聊天与纠正走 SSE（`meta` → `delta`* → `done` | `error`），其余接口为普通 JSON。
 */
import { ApiError, apiRequest, createNetworkError, readApiError } from './client';
import { readEventStream } from './sse';

export type MessageSenderType = 'user' | 'assistant';
export type MessageStatus = 'pending' | 'generating' | 'success' | 'failed';

export interface Session {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  sender_type: MessageSenderType;
  content: string;
  /** 后端返回的场景标识，如 `persona_guide` / `persona_correction` */
  scene: string | null;
  status: MessageStatus;
  reply_to_message_id: string | null;
  request_id: string | null;
  created_at: string;
}

/** 与后端 `personaMessageSchema` / `personaCorrectionSchema` 保持一致 */
export const PERSONA_MESSAGE_MAX_LENGTH = 2000;
export const PERSONA_CORRECTION_MAX_LENGTH = 1000;

export async function createSession(): Promise<Session> {
  const { session } = await apiRequest<{ session: Session }>('/persona/sessions', {
    method: 'POST',
    body: {},
  });
  return session;
}

export async function listSessions(): Promise<Session[]> {
  const { sessions } = await apiRequest<{ sessions: Session[] }>('/persona/sessions');
  return sessions;
}

export async function listMessages(sessionId: string): Promise<Message[]> {
  const { messages } = await apiRequest<{ messages: Message[] }>(
    `/persona/sessions/${encodeURIComponent(sessionId)}/messages`,
  );
  return messages;
}

/** A5 主动引导：会话已有 AI 消息时后端返回 null，前端据此不重复展示 */
export async function requestGuide(sessionId: string): Promise<Message | null> {
  const { assistant_message } = await apiRequest<{ assistant_message: Message | null }>(
    '/persona/guide',
    { method: 'POST', body: { session_id: sessionId } },
  );
  return assistant_message;
}

export async function regenerateMessage(messageId: string): Promise<Message> {
  const { assistant_message } = await apiRequest<{ assistant_message: Message }>(
    `/persona/messages/${encodeURIComponent(messageId)}/regenerate`,
    { method: 'POST', body: {} },
  );
  return assistant_message;
}

export interface StreamMeta {
  message_id: string;
  user_message_id: string;
  session_id: string;
  request_id: string;
  scene: string;
}

export interface StreamDone {
  message_id: string;
  status: MessageStatus;
  message: Message;
}

export interface StreamFailure {
  code: string;
  message: string;
  request_id: string | null;
}

export interface StreamHandlers {
  onMeta(meta: StreamMeta): void;
  onDelta(text: string): void;
  onDone(payload: StreamDone): void;
  onError(failure: StreamFailure): void;
}

function parseData<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * 发起一次 SSE 生成。
 * - 流开始前的失败（非 2xx、网络异常）以 ApiError 抛出，此时后端尚未落库任何消息；
 * - 流内的业务失败通过 `onError` 回调（后端已把 AI 消息标记为 failed 并保留片段）；
 * - 流未收到 `done` / `error` 就结束视为中断，抛出 STREAM_INTERRUPTED。
 */
async function openStream(
  path: string,
  body: unknown,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw createNetworkError();
  }

  if (!response.ok) {
    throw await readApiError(response);
  }

  let settled = false;

  await readEventStream(response, ({ event, data }) => {
    if (event === 'meta') {
      const meta = parseData<StreamMeta>(data);
      if (meta) {
        handlers.onMeta(meta);
      }
      return;
    }

    if (event === 'delta') {
      const delta = parseData<{ text?: unknown }>(data);
      if (delta && typeof delta.text === 'string') {
        handlers.onDelta(delta.text);
      }
      return;
    }

    if (event === 'done') {
      const payload = parseData<StreamDone>(data);
      if (payload) {
        settled = true;
        handlers.onDone(payload);
      }
      return;
    }

    if (event === 'error') {
      const failure = parseData<StreamFailure>(data);
      if (failure) {
        settled = true;
        handlers.onError({
          code: failure.code,
          message: failure.message,
          request_id: failure.request_id ?? null,
        });
      }
    }
  });

  if (!settled) {
    throw new ApiError({
      code: 'STREAM_INTERRUPTED',
      message: '回复生成中断，请重试',
      requestId: null,
      details: null,
      status: 0,
    });
  }
}

export function streamChat(
  input: { sessionId: string; message: string },
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  return openStream(
    '/persona/chat',
    { session_id: input.sessionId, message: input.message },
    handlers,
    signal,
  );
}

export function streamCorrection(
  input: { sessionId: string; messageId: string; correction: string },
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  return openStream(
    '/persona/correction',
    {
      session_id: input.sessionId,
      message_id: input.messageId,
      correction: input.correction,
    },
    handlers,
    signal,
  );
}
