import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { isApiError } from '../../api/client';
import {
  createSession,
  type Message,
  regenerateMessage,
  requestGuide,
  type Session,
  streamChat,
  streamCorrection,
  type StreamHandlers,
} from '../../api/persona';
import { queryKeys } from '../../api/queryKeys';
import { describePersonaError } from './errors';
import { personaStore } from './personaStore';

/**
 * 培养界面的全部写操作。
 *
 * 所有状态变更只写 TanStack Query 缓存与模块级 store，不写组件本地 state，
 * 因此生成过程中切换到审核界面再切回，页面重新挂载后仍能看到进行中的生成与最终结果。
 */

function createLocalId(): string {
  return `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

interface StreamTurnInput {
  sessionId: string;
  busyKind: 'chat' | 'correction';
  userContent: string;
  userScene: string | null;
  /** 纠正时指向被纠正的 AI 消息 */
  replyToMessageId: string | null;
  open: (handlers: StreamHandlers, signal: AbortSignal) => Promise<void>;
  /** 流未开始（后端未落库）时把输入还给用户 */
  rollback: () => void;
}

export function usePersonaActions() {
  const queryClient = useQueryClient();

  const writeMessages = useCallback(
    (sessionId: string, updater: (messages: Message[]) => Message[]) => {
      queryClient.setQueryData<Message[]>(queryKeys.persona.messages(sessionId), (previous) =>
        updater(previous ?? []),
      );
    },
    [queryClient],
  );

  const resyncMessages = useCallback(
    async (sessionId: string) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.persona.messages(sessionId) });
    },
    [queryClient],
  );

  /** 没有会话时创建一条，并设为当前会话 */
  const ensureSession = useCallback(async (): Promise<Session | null> => {
    personaStore.setNotice(null);
    try {
      const session = await createSession();
      queryClient.setQueryData<Session[]>(queryKeys.persona.sessions(), (previous) =>
        previous ? [session, ...previous.filter((item) => item.id !== session.id)] : [session],
      );
      personaStore.setSessionId(session.id);
      return session;
    } catch (error) {
      personaStore.setNotice(describePersonaError(error, '创建会话失败'));
      return null;
    }
  }, [queryClient]);

  /** A5 主动引导：会话已有 AI 消息时后端返回 null */
  const runGuide = useCallback(
    async (sessionId: string): Promise<void> => {
      personaStore.setNotice(null);
      personaStore.setGuideFailed(false);
      personaStore.setBusy({ kind: 'guide', messageId: null });
      try {
        const message = await requestGuide(sessionId);
        if (message) {
          writeMessages(sessionId, (messages) =>
            messages.some((item) => item.id === message.id) ? messages : [...messages, message],
          );
        } else {
          // 后端判定已有 AI 消息：以服务端为准重新拉取
          await resyncMessages(sessionId);
        }
      } catch (error) {
        personaStore.setGuideFailed(true);
        personaStore.setNotice(describePersonaError(error, '引导生成失败'));
      } finally {
        personaStore.setBusy(null);
      }
    },
    [resyncMessages, writeMessages],
  );

  /** 一次流式生成：用户消息立即上屏，AI 消息占位并按 delta 增量渲染 */
  const runStream = useCallback(
    async (input: StreamTurnInput): Promise<void> => {
      const { sessionId, busyKind, userContent, userScene, replyToMessageId, open, rollback } =
        input;
      const localUserId = createLocalId();
      const controller = personaStore.beginStream();

      personaStore.setNotice(null);
      personaStore.setBusy({ kind: busyKind, messageId: null });

      writeMessages(sessionId, (messages) => [
        ...messages,
        {
          id: localUserId,
          conversation_id: sessionId,
          sender_type: 'user',
          content: userContent,
          scene: userScene,
          status: 'success',
          reply_to_message_id: null,
          request_id: null,
          created_at: nowIso(),
        },
      ]);

      let assistantId: string | null = null;
      let started = false;

      const handlers: StreamHandlers = {
        onMeta(meta) {
          started = true;
          assistantId = meta.message_id;
          personaStore.setBusy({ kind: busyKind, messageId: meta.message_id });
          writeMessages(sessionId, (messages) => {
            const withRealUserId = messages.map((message) =>
              message.id === localUserId
                ? {
                    ...message,
                    id: meta.user_message_id,
                    conversation_id: meta.session_id,
                    scene: meta.scene,
                  }
                : message,
            );
            if (withRealUserId.some((message) => message.id === meta.message_id)) {
              return withRealUserId;
            }
            return [
              ...withRealUserId,
              {
                id: meta.message_id,
                conversation_id: meta.session_id,
                sender_type: 'assistant',
                content: '',
                scene: meta.scene,
                status: 'generating',
                reply_to_message_id: replyToMessageId,
                request_id: meta.request_id,
                created_at: nowIso(),
              },
            ];
          });
        },

        onDelta(text) {
          const id = assistantId;
          if (id === null) {
            return;
          }
          writeMessages(sessionId, (messages) =>
            messages.map((message) =>
              message.id === id ? { ...message, content: message.content + text } : message,
            ),
          );
        },

        onDone(payload) {
          writeMessages(sessionId, (messages) =>
            messages.some((message) => message.id === payload.message_id)
              ? messages.map((message) =>
                  message.id === payload.message_id ? payload.message : message,
                )
              : [...messages, payload.message],
          );
          personaStore.clearFailure(payload.message_id);
        },

        onError(failure) {
          const id = assistantId;
          if (id === null) {
            return;
          }
          writeMessages(sessionId, (messages) =>
            messages.map((message) =>
              message.id === id ? { ...message, status: 'failed' } : message,
            ),
          );
          personaStore.setFailure(id, { code: failure.code, message: failure.message });
        },
      };

      try {
        await open(handlers, controller.signal);
      } catch (error) {
        if (isAbortError(error)) {
          return;
        }

        if (!started) {
          // 流未开始：后端尚未落库，撤回乐观消息并把输入还给用户
          writeMessages(sessionId, (messages) =>
            messages.filter((message) => message.id !== localUserId),
          );
          rollback();
          personaStore.setNotice(describePersonaError(error, '发送失败'));
        } else {
          const id = assistantId;
          if (id !== null) {
            writeMessages(sessionId, (messages) =>
              messages.map((message) =>
                message.id === id ? { ...message, status: 'failed' } : message,
              ),
            );
            personaStore.setFailure(id, {
              code: isApiError(error) ? error.code : 'STREAM_INTERRUPTED',
              message: isApiError(error) ? error.message : '回复生成中断，请重试',
            });
          }
          personaStore.setNotice(describePersonaError(error, '回复生成中断'));
          // 连接断开时后端已把消息标记为失败，重新拉取以对齐服务端状态
          await resyncMessages(sessionId);
        }
      } finally {
        personaStore.endStream(controller);
        personaStore.setBusy(null);
      }
    },
    [resyncMessages, writeMessages],
  );

  const sendMessage = useCallback(
    async (sessionId: string, content: string): Promise<void> => {
      const trimmed = content.trim();
      if (trimmed.length === 0) {
        return;
      }
      personaStore.setDraft('');
      await runStream({
        sessionId,
        busyKind: 'chat',
        userContent: trimmed,
        userScene: null,
        replyToMessageId: null,
        open: (handlers, signal) =>
          streamChat({ sessionId, message: trimmed }, handlers, signal),
        rollback: () => personaStore.setDraft(trimmed),
      });
    },
    [runStream],
  );

  /** A2 纠正：新增一条 AI 消息并关联被纠正的消息，原消息保持不变 */
  const submitCorrection = useCallback(
    async (sessionId: string, messageId: string, correction: string): Promise<void> => {
      const trimmed = correction.trim();
      if (trimmed.length === 0) {
        return;
      }
      personaStore.clearCorrectionDraft(messageId);
      personaStore.setOpenCorrectionId(null);
      await runStream({
        sessionId,
        busyKind: 'correction',
        userContent: trimmed,
        userScene: 'persona_correction',
        replyToMessageId: messageId,
        open: (handlers, signal) =>
          streamCorrection({ sessionId, messageId, correction: trimmed }, handlers, signal),
        rollback: () => {
          personaStore.setCorrectionDraft(messageId, trimmed);
          personaStore.setOpenCorrectionId(messageId);
        },
      });
    },
    [runStream],
  );

  /** 重新生成 / 失败重试：新增一条 AI 消息并保留历史版本 */
  const regenerate = useCallback(
    async (sessionId: string, messageId: string): Promise<void> => {
      personaStore.setNotice(null);
      personaStore.setBusy({ kind: 'regenerate', messageId });
      try {
        const message = await regenerateMessage(messageId);
        writeMessages(sessionId, (messages) =>
          messages.some((item) => item.id === message.id)
            ? messages.map((item) => (item.id === message.id ? message : item))
            : [...messages, message],
        );
      } catch (error) {
        personaStore.setNotice(describePersonaError(error, '重新生成失败'));
        // 失败时后端已新增一条 failed 消息，重新拉取以呈现并提供重试入口
        await resyncMessages(sessionId);
      } finally {
        personaStore.setBusy(null);
      }
    },
    [resyncMessages, writeMessages],
  );

  return { ensureSession, runGuide, sendMessage, submitCorrection, regenerate };
}
