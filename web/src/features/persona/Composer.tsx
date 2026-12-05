import type { FormEvent, KeyboardEvent } from 'react';
import { PERSONA_MESSAGE_MAX_LENGTH } from '../../api/persona';
import { Button, Textarea } from '../../design';
import type { PersonaBusy } from './personaStore';

const BUSY_HINTS: Record<PersonaBusy['kind'], string> = {
  guide: '正在生成引导消息，发送暂时不可用',
  chat: 'AI 正在生成回复，发送暂时不可用',
  correction: '正在生成纠正后的回答，发送暂时不可用',
  regenerate: '正在重新生成回答，发送暂时不可用',
};

export interface ComposerProps {
  draft: string;
  busy: PersonaBusy | null;
  /** 会话尚未就绪时禁用发送 */
  disabled?: boolean;
  onDraftChange: (value: string) => void;
  onSend: () => void;
}

/**
 * 底部输入区：Enter 发送、Shift+Enter 换行。
 * 生成中只禁用发送，输入框保持可编辑，草稿不会丢。
 */
export function Composer({ draft, busy, disabled = false, onDraftChange, onSend }: ComposerProps) {
  const trimmed = draft.trim();
  const tooLong = trimmed.length > PERSONA_MESSAGE_MAX_LENGTH;
  const canSend = !disabled && busy === null && trimmed.length > 0 && !tooLong;

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey) {
      return;
    }
    // 中文输入法组字过程中按 Enter 不应发送
    if (event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    if (canSend) {
      onSend();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSend) {
      onSend();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="sticky bottom-0 z-10 border-t border-line bg-paper pt-4 pb-5">
      <Textarea
        label="写给 AI 分身"
        rows={3}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="说说你希望我记住的事，或直接问我一个问题"
        hint="Enter 发送，Shift+Enter 换行"
        error={tooLong ? `消息最多 ${PERSONA_MESSAGE_MAX_LENGTH} 字` : undefined}
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="text-sm text-ink-muted">
          {busy ? BUSY_HINTS[busy.kind] : `${trimmed.length} / ${PERSONA_MESSAGE_MAX_LENGTH}`}
        </p>
        <Button type="submit" disabled={!canSend} loading={busy?.kind === 'chat'}>
          发送
        </Button>
      </div>
    </form>
  );
}
