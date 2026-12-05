import type { FormEvent } from 'react';
import { PERSONA_CORRECTION_MAX_LENGTH, type Message } from '../../api/persona';
import { Button, Textarea } from '../../design';
import type { MessageFailure, PersonaBusy } from './personaStore';

const SCENE_LABELS: Record<string, string> = {
  persona_guide: '主动引导',
  persona_correction: '纠正',
  persona_question: '回答提问',
  persona_chat: '对话',
};

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function brief(text: string, max = 36): string {
  const trimmed = text.trim();
  const chars = Array.from(trimmed);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : trimmed;
}

export interface MessageItemProps {
  message: Message;
  /** 被纠正 / 被重新生成的原消息，用于「回应上一条」标注 */
  replyTarget?: Message;
  failure?: MessageFailure;
  busy: PersonaBusy | null;
  correctionOpen: boolean;
  correctionDraft: string;
  onToggleCorrection: (messageId: string) => void;
  onCorrectionDraftChange: (messageId: string, value: string) => void;
  onSubmitCorrection: (messageId: string) => void;
  onRegenerate: (messageId: string) => void;
}

/**
 * 单条消息：用细线、留白与标签区分用户与 AI，不使用气泡。
 * AI 消息提供「纠正」「重新生成」入口；失败时展示错误提示与「重试」。
 */
export function MessageItem({
  message,
  replyTarget,
  failure,
  busy,
  correctionOpen,
  correctionDraft,
  onToggleCorrection,
  onCorrectionDraftChange,
  onSubmitCorrection,
  onRegenerate,
}: MessageItemProps) {
  const isUser = message.sender_type === 'user';
  const isGenerating = message.status === 'generating';
  const isFailed = message.status === 'failed';
  const sceneLabel = message.scene ? SCENE_LABELS[message.scene] : undefined;
  const actionsDisabled = busy !== null;
  const canSubmitCorrection =
    !actionsDisabled &&
    correctionDraft.trim().length > 0 &&
    correctionDraft.trim().length <= PERSONA_CORRECTION_MAX_LENGTH;

  function handleCorrectionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmitCorrection) {
      onSubmitCorrection(message.id);
    }
  }

  return (
    <article className="border-t border-line py-5 first:border-t-0">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={`text-sm font-medium ${isUser ? 'text-ink' : 'text-accent'}`}>
          {isUser ? '你' : 'AI 分身'}
        </span>
        {sceneLabel ? <span className="text-xs text-ink-faint">{sceneLabel}</span> : null}
        <span className="text-xs text-ink-faint">{formatTime(message.created_at)}</span>
        {isGenerating ? <span className="text-xs text-ink-muted">生成中…</span> : null}
        {isFailed ? <span className="text-xs text-danger">生成失败</span> : null}
        {!isUser && !isGenerating && !isFailed ? (
          <span className="text-xs text-ink-faint">已完成</span>
        ) : null}
      </header>

      {replyTarget ? (
        <p className="mt-2 border-l border-line-strong pl-3 text-sm text-ink-muted">
          {message.scene === 'persona_correction' ? '纠正自' : '重新生成自'}：
          {brief(replyTarget.content) || '（原消息无内容）'}
        </p>
      ) : null}

      {message.content.length > 0 ? (
        <p className="mt-2 whitespace-pre-wrap break-words text-base text-ink">{message.content}</p>
      ) : isGenerating ? (
        <p className="mt-2 text-sm text-ink-faint">正在生成回复…</p>
      ) : null}

      {isFailed ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {failure?.message ?? '生成失败，可重试。'}
        </p>
      ) : null}

      {!isUser && !isGenerating ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {isFailed ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => onRegenerate(message.id)}
            >
              重试
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => onRegenerate(message.id)}
            >
              重新生成
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={actionsDisabled}
            onClick={() => onToggleCorrection(message.id)}
          >
            {correctionOpen ? '收起纠正' : '纠正'}
          </Button>
        </div>
      ) : null}

      {!isUser && correctionOpen ? (
        <form
          onSubmit={handleCorrectionSubmit}
          className="mt-4 border-l-2 border-line-strong pl-3 sm:pl-4"
        >
          <Textarea
            label="纠正这条回答"
            rows={3}
            value={correctionDraft}
            disabled={actionsDisabled}
            onChange={(event) => onCorrectionDraftChange(message.id, event.target.value)}
            hint={`最多 ${PERSONA_CORRECTION_MAX_LENGTH} 字。提交后会新增一条回答，原回答保持不变。`}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={!canSubmitCorrection}>
              提交纠正
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => onToggleCorrection(message.id)}
            >
              取消
            </Button>
          </div>
        </form>
      ) : null}
    </article>
  );
}
