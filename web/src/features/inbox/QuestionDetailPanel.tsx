import { useState, type FormEvent } from 'react';
import {
  ANSWER_CONTENT_MAX_LENGTH,
  type Answer,
  type EditAnswerInput,
  type InboxQuestion,
} from '../../api/inbox';
import type { QuestionStatus } from '../../api/questions';
import { Button, Divider, ErrorStatus, FormAlert, LoadingStatus, Textarea } from '../../design';
import { StatusTagView } from './QuestionListItem';
import {
  askerHandle,
  askerName,
  formatDateTime,
  generationTag,
  isTransientStatus,
  reviewTag,
} from './status';

/** 进行中的审核操作；`regenerating` 表示请求已受理、正在轮询生成结果 */
export type ReviewBusyKind =
  | 'publish'
  | 'edit'
  | 'draft'
  | 'reject'
  | 'regenerate'
  | 'regenerating';

type PanelMode = 'view' | 'confirm-publish' | 'confirm-reject' | 'edit';

export interface QuestionDetailPanelProps {
  question: InboxQuestion;
  answer: Answer | null;
  busy: ReviewBusyKind | null;
  /** 移动端返回列表 */
  onBack: () => void;
  onPublish: (questionId: string) => void;
  onReject: (questionId: string) => void;
  onEdit: (input: EditAnswerInput) => void;
  onRegenerate: (questionId: string, baseline: QuestionStatus) => void;
}

/**
 * 一封来信与其回信草稿。
 * 问题像来信，AI 回答像待寄出的回信：细线分隔，AI 原文与最终内容各自成块。
 * 审核操作只在回答处于 `awaiting_review` 时可用。
 */
export function QuestionDetailPanel({
  question,
  answer,
  busy,
  onBack,
  onPublish,
  onReject,
  onEdit,
  onRegenerate,
}: QuestionDetailPanelProps) {
  const [mode, setMode] = useState<PanelMode>('view');
  const [draft, setDraft] = useState(() => answer?.final_content ?? answer?.ai_content ?? '');

  const generation = generationTag(question.status);
  const review = reviewTag(answer?.status ?? null);
  const aiContent = answer?.ai_content ?? '';
  const finalContent = answer?.final_content ?? null;
  const edited = finalContent !== null && finalContent !== aiContent;
  const awaitingReview = answer?.status === 'awaiting_review';
  const transient = isTransientStatus(question.status);
  const regenerating = busy === 'regenerate' || busy === 'regenerating';
  const actionsDisabled = busy !== null;
  const handle = askerHandle(question);

  const trimmed = draft.trim();
  const draftError =
    trimmed.length === 0
      ? '回答内容不能为空'
      : trimmed.length > ANSWER_CONTENT_MAX_LENGTH
        ? `回答内容最多 ${ANSWER_CONTENT_MAX_LENGTH} 字`
        : undefined;
  const draftValid = draftError === undefined;

  function handleEditSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draftValid && !actionsDisabled) {
      onEdit({ questionId: question.id, content: trimmed, publish: true });
    }
  }

  function handleSaveDraft() {
    if (draftValid && !actionsDisabled) {
      onEdit({ questionId: question.id, content: trimmed, publish: false });
    }
  }

  return (
    <article>
      <div className="lg:hidden">
        <Button variant="ghost" size="sm" onClick={onBack}>
          返回列表
        </Button>
      </div>

      <header className="border-b border-line pb-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs tracking-[0.2em] text-ink-faint">来信</span>
          {review ? <StatusTagView tag={review} /> : null}
          <StatusTagView tag={generation} />
        </div>
        <p className="mt-3 text-sm text-ink-muted">
          {askerName(question)}
          {handle ? <span className="text-ink-faint"> @{handle}</span> : null}
          <span className="text-ink-faint"> · {formatDateTime(question.created_at)}</span>
        </p>
      </header>

      <p className="mt-4 whitespace-pre-wrap break-words text-base text-ink">{question.content}</p>

      <Divider dashed className="my-6" />

      <section aria-labelledby="answer-heading">
        <h2 id="answer-heading" className="font-serif text-lg text-ink">
          AI 起草的回答
        </h2>

        {question.status === 'failed' ? (
          <div className="mt-3">
            <ErrorStatus
              title="AI 分身没能起草出回答"
              message="生成过程出错了，问题已保留，可以重试一次。"
              onRetry={() => onRegenerate(question.id, question.status)}
              retryLabel="重试"
              retrying={regenerating}
            />
          </div>
        ) : transient || regenerating ? (
          <div className="mt-3">
            <LoadingStatus
              label={regenerating ? '正在重新生成回答…' : 'AI 分身正在起草回答…'}
            />
            <p className="mt-2 text-sm text-ink-faint">
              生成完成后会进入待审核，由你确认后才会公开。
            </p>
          </div>
        ) : answer === null ? (
          <p className="mt-3 text-sm text-ink-faint">这条提问还没有回答。</p>
        ) : (
          <>
            {edited ? (
              <>
                <div className="mt-3 border-l-2 border-accent pl-3 sm:pl-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs tracking-[0.2em] text-ink-faint">最终内容</span>
                    <span className="rounded-xs border border-accent px-1.5 py-0.5 text-xs text-accent">
                      已修改
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-base text-ink">
                    {finalContent}
                  </p>
                </div>
                <div className="mt-4 border-l-2 border-line-strong pl-3 sm:pl-4">
                  <span className="text-xs tracking-[0.2em] text-ink-faint">AI 原文</span>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-muted">
                    {aiContent || '（AI 原文为空）'}
                  </p>
                </div>
              </>
            ) : (
              <div className="mt-3 border-l-2 border-line-strong pl-3 sm:pl-4">
                <span className="text-xs tracking-[0.2em] text-ink-faint">AI 回答</span>
                <p className="mt-2 whitespace-pre-wrap break-words text-base text-ink">
                  {aiContent || '（AI 没有返回内容）'}
                </p>
              </div>
            )}

            {answer.status === 'published' ? (
              <p className="mt-4 text-sm text-ink-muted">
                已发布于 {formatDateTime(answer.published_at)}，公开主页可见。
              </p>
            ) : null}
            {answer.status === 'rejected' ? (
              <p className="mt-4 text-sm text-ink-muted">
                已拒绝，不会出现在公开主页，也不能再发布。
              </p>
            ) : null}

            {awaitingReview && mode === 'edit' ? (
              <form onSubmit={handleEditSubmit} className="mt-4">
                <Textarea
                  label="修改后的回答"
                  rows={8}
                  value={draft}
                  disabled={actionsDisabled}
                  onChange={(event) => setDraft(event.target.value)}
                  error={draftError}
                  hint={
                    <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <span>
                        最多 {ANSWER_CONTENT_MAX_LENGTH} 字，首尾空白不计。AI 原文会一直保留。
                      </span>
                      <span>
                        {trimmed.length} / {ANSWER_CONTENT_MAX_LENGTH}
                      </span>
                    </span>
                  }
                />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    type="submit"
                    disabled={!draftValid || actionsDisabled}
                    loading={busy === 'edit'}
                  >
                    发布修改后的回答
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!draftValid || actionsDisabled}
                    loading={busy === 'draft'}
                    onClick={handleSaveDraft}
                  >
                    只保存草稿
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={actionsDisabled}
                    onClick={() => setMode('view')}
                  >
                    取消
                  </Button>
                </div>
              </form>
            ) : null}

            {awaitingReview && mode !== 'edit' ? (
              <>
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    disabled={actionsDisabled}
                    onClick={() => setMode('confirm-publish')}
                  >
                    直接发布
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={actionsDisabled}
                    onClick={() => setMode('edit')}
                  >
                    修改后发布
                  </Button>
                  <Button
                    variant="danger"
                    disabled={actionsDisabled}
                    onClick={() => setMode('confirm-reject')}
                  >
                    拒绝回答
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={actionsDisabled}
                    onClick={() => onRegenerate(question.id, question.status)}
                  >
                    重新生成
                  </Button>
                </div>

                {mode === 'confirm-publish' ? (
                  <div className="mt-4">
                    <FormAlert tone="info" title="确认直接发布这条回答？">
                      发布后它会出现在你的公开主页，访客与提问者都能看到。
                    </FormAlert>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button
                        disabled={actionsDisabled}
                        loading={busy === 'publish'}
                        onClick={() => onPublish(question.id)}
                      >
                        确认发布
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={actionsDisabled}
                        onClick={() => setMode('view')}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}

                {mode === 'confirm-reject' ? (
                  <div className="mt-4">
                    <FormAlert tone="warning" title="确认拒绝这条回答？">
                      拒绝后它不会出现在公开主页，也不能再发布。
                    </FormAlert>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Button
                        variant="danger"
                        disabled={actionsDisabled}
                        loading={busy === 'reject'}
                        onClick={() => onReject(question.id)}
                      >
                        确认拒绝
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={actionsDisabled}
                        onClick={() => setMode('view')}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </section>
    </article>
  );
}
