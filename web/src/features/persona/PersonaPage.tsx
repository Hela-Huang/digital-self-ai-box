import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import {
  Button,
  EmptyStatus,
  ErrorStatus,
  ForbiddenStatus,
  FormAlert,
  LoadingStatus,
  PageHeader,
} from '../../design';
import { Composer } from './Composer';
import { MessageItem } from './MessageItem';
import { personaStore, usePersonaState } from './personaStore';
import { usePersonaMessages, usePersonaSessions } from './queries';
import { usePersonaActions } from './usePersonaActions';

interface QueryErrorStatusProps {
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  onResetSession?: () => void;
}

/** 加载失败的统一呈现：区分登录失效、无权限与一般错误 */
function QueryErrorStatus({
  error,
  onRetry,
  retrying = false,
  onResetSession,
}: QueryErrorStatusProps) {
  if (isApiError(error) && error.code === 'AUTH_REQUIRED') {
    return (
      <ForbiddenStatus
        title="登录已失效"
        message="登录状态已失效，请重新登录后继续。"
        action={
          <Link
            to="/login"
            className="text-sm text-accent underline underline-offset-4 hover:text-accent-strong"
          >
            去登录
          </Link>
        }
      />
    );
  }

  if (isApiError(error) && error.code === 'FORBIDDEN') {
    return (
      <ForbiddenStatus
        title="无权限"
        message={error.message}
        action={
          onResetSession ? (
            <Button variant="secondary" size="sm" onClick={onResetSession}>
              改用最近会话
            </Button>
          ) : undefined
        }
      />
    );
  }

  return (
    <ErrorStatus
      title="加载失败"
      message={isApiError(error) ? error.message : '请稍后重试。'}
      onRetry={onRetry}
      retrying={retrying}
    />
  );
}

/**
 * 培养 AI 分身主界面。
 * 会话、未发送草稿与生成状态都存放在路由出口之上的容器里，切换到审核界面不会丢失。
 */
export function PersonaPage() {
  const state = usePersonaState();
  const { sessionId, busy } = state;
  const sessionsQuery = usePersonaSessions();
  const messagesQuery = usePersonaMessages(sessionId);
  const actions = usePersonaActions();
  const creatingSession = useRef(false);
  const listEndRef = useRef<HTMLDivElement>(null);

  const messages = useMemo(() => messagesQuery.data ?? [], [messagesQuery.data]);
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );

  // 进入时选定最近一条会话，没有则创建
  useEffect(() => {
    const sessions = sessionsQuery.data;
    if (!sessions) {
      return;
    }
    if (sessionId !== null && sessions.some((session) => session.id === sessionId)) {
      return;
    }
    if (sessions.length > 0) {
      personaStore.setSessionId(sessions[0].id);
      return;
    }
    if (creatingSession.current) {
      return;
    }
    creatingSession.current = true;
    void actions.ensureSession().finally(() => {
      creatingSession.current = false;
    });
  }, [sessionsQuery.data, sessionId]);

  // 首次进入自动引导：当前会话没有任何 AI 消息时触发一次
  useEffect(() => {
    if (sessionId === null || messagesQuery.isPending || messagesQuery.isError) {
      return;
    }
    if (busy !== null) {
      return;
    }
    if (messages.some((message) => message.sender_type === 'assistant')) {
      return;
    }
    if (personaStore.hasGuideRequested(sessionId)) {
      return;
    }
    personaStore.markGuideRequested(sessionId);
    void actions.runGuide(sessionId);
  }, [sessionId, messagesQuery.isPending, messagesQuery.isError, messages, busy]);

  // 新消息与增量内容到达时贴底
  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  function handleSend() {
    if (sessionId !== null) {
      void actions.sendMessage(sessionId, state.draft);
    }
  }

  function handleToggleCorrection(messageId: string) {
    personaStore.setOpenCorrectionId(state.openCorrectionId === messageId ? null : messageId);
  }

  function handleSubmitCorrection(messageId: string) {
    if (sessionId !== null) {
      void actions.submitCorrection(sessionId, messageId, state.correctionDrafts[messageId] ?? '');
    }
  }

  function handleRegenerate(messageId: string) {
    if (sessionId !== null) {
      void actions.regenerate(sessionId, messageId);
    }
  }

  const isLoading =
    sessionsQuery.isPending || (sessionId !== null && messagesQuery.isPending);

  return (
    <div>
      <PageHeader
        eyebrow="信箱 · 培养"
        title="培养 AI 分身"
        description="告诉我你是谁、怎么想问题。我会记住你的偏好，并替你回答别人放进提问箱的问题。"
      />

      {state.notice ? (
        <div className="mt-4">
          <FormAlert tone={state.notice.tone} title={state.notice.title}>
            {state.notice.message}
          </FormAlert>
          <div className="mt-2">
            <Button variant="ghost" size="sm" onClick={() => personaStore.setNotice(null)}>
              知道了
            </Button>
          </div>
        </div>
      ) : null}

      <section aria-label="对话记录" className="mt-6">
        {sessionsQuery.isError ? (
          <QueryErrorStatus
            error={sessionsQuery.error}
            onRetry={() => void sessionsQuery.refetch()}
            retrying={sessionsQuery.isFetching}
          />
        ) : messagesQuery.isError ? (
          <QueryErrorStatus
            error={messagesQuery.error}
            onRetry={() => void messagesQuery.refetch()}
            retrying={messagesQuery.isFetching}
            onResetSession={() => personaStore.setSessionId(null)}
          />
        ) : isLoading ? (
          <LoadingStatus label="正在载入对话记录…" />
        ) : messages.length === 0 ? (
          sessionId === null ? (
            <EmptyStatus
              title="还没有会话"
              message="创建一条会话后就可以开始培养你的 AI 分身。"
              action={
                <Button variant="secondary" size="sm" onClick={() => void actions.ensureSession()}>
                  创建会话
                </Button>
              }
            />
          ) : state.guideFailed ? (
            <ErrorStatus
              title="引导生成失败"
              message={state.notice?.message ?? '请稍后重试。'}
              onRetry={() => void actions.runGuide(sessionId)}
              retryLabel="重试引导"
              retrying={busy?.kind === 'guide'}
            />
          ) : busy?.kind === 'guide' ? (
            <LoadingStatus label="正在生成引导消息…" />
          ) : (
            <EmptyStatus
              title="还没有对话记录"
              message="在下方写下第一句话，我会开始了解你。"
            />
          )
        ) : (
          <>
            {messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                replyTarget={
                  message.reply_to_message_id
                    ? messageById.get(message.reply_to_message_id)
                    : undefined
                }
                failure={state.failures[message.id]}
                busy={busy}
                correctionOpen={state.openCorrectionId === message.id}
                correctionDraft={state.correctionDrafts[message.id] ?? ''}
                onToggleCorrection={handleToggleCorrection}
                onCorrectionDraftChange={(messageId, value) =>
                  personaStore.setCorrectionDraft(messageId, value)
                }
                onSubmitCorrection={handleSubmitCorrection}
                onRegenerate={handleRegenerate}
              />
            ))}
            {busy?.kind === 'regenerate' ? (
              <p className="border-t border-line py-5 text-sm text-ink-muted">
                正在重新生成回答…
              </p>
            ) : null}
            <div ref={listEndRef} />
          </>
        )}
      </section>

      <div className="mt-6">
        <Composer
          draft={state.draft}
          busy={busy}
          disabled={sessionId === null}
          onDraftChange={(value) => personaStore.setDraft(value)}
          onSend={handleSend}
        />
      </div>
    </div>
  );
}
