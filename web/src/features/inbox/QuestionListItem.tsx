import type { InboxQuestion } from '../../api/inbox';
import {
  askerName,
  formatShortTime,
  generationTag,
  reviewTag,
  TAG_CLASSES,
  type StatusTag,
} from './status';

export function StatusTagView({ tag }: { tag: StatusTag }) {
  return (
    <span className={`rounded-xs border px-1.5 py-0.5 text-xs ${TAG_CLASSES[tag.tone]}`}>
      {tag.label}
    </span>
  );
}

export interface QuestionListItemProps {
  question: InboxQuestion;
  selected: boolean;
  onSelect: (questionId: string) => void;
}

/**
 * 一封来信的摘要：审核状态在前（待审核用强调色与左侧竖线突出），
 * 生成状态其次；匿名问题只显示「匿名提问」。
 */
export function QuestionListItem({ question, selected, onSelect }: QuestionListItemProps) {
  const review = reviewTag(question.answer?.status ?? null);
  const generation = generationTag(question.status);
  const awaitingReview = question.answer?.status === 'awaiting_review';
  const time = formatShortTime(question.created_at);

  return (
    <button
      type="button"
      onClick={() => onSelect(question.id)}
      aria-current={selected ? 'true' : undefined}
      className={`w-full border-b border-l-2 border-line px-4 py-4 text-left transition-colors hover:bg-paper-sunken ${
        awaitingReview ? 'border-l-accent' : 'border-l-transparent'
      } ${selected ? 'bg-paper-sunken' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {review ? <StatusTagView tag={review} /> : null}
        <StatusTagView tag={generation} />
        {time ? <span className="ml-auto text-xs text-ink-faint">{time}</span> : null}
      </div>

      <p className="mt-2 line-clamp-2 text-sm break-words text-ink">{question.content}</p>

      <p className="mt-2 text-xs text-ink-muted">{askerName(question)}</p>
    </button>
  );
}
