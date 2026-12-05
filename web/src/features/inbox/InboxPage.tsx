import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import type { EditAnswerInput } from '../../api/inbox';
import { queryKeys } from '../../api/queryKeys';
import type { QuestionStatus } from '../../api/questions';
import {
  Button,
  EmptyStatus,
  ErrorStatus,
  ForbiddenStatus,
  FormAlert,
  LoadingStatus,
  PageHeader,
} from '../../design';
import { QuestionDetailPanel, type ReviewBusyKind } from './QuestionDetailPanel';
import { QuestionListItem } from './QuestionListItem';
import {
  describeReviewError,
  errorMessage,
  isAuthExpiredError,
  isForbiddenError,
  isNotFoundError,
  type InboxNotice,
} from './errors';
import {
  INBOX_STATUS_POLL_INTERVAL_MS,
  useInboxList,
  useQuestionDetail,
  useReviewMutations,
} from './queries';
import { isTransientStatus } from './status';

/** 重新生成后的最长等待时间：30 秒 */
const REGENERATE_TIMEOUT_MS = 30_000;

const DESKTOP_QUERY = '(min-width: 1024px)';

function subscribeDesktop(onChange: () => void): () => void {
  const mql = window.matchMedia(DESKTOP_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

function getDesktop(): boolean {
  return window.matchMedia(DESKTOP_QUERY).matches;
}

/** 桌面宽度下列表与详情并排；移动端二者切换，不并排挤压 */
function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeDesktop, getDesktop, () => true);
}

interface RegenerateState {
  questionId: string;
  startedAt: number;
  /** 触发前的状态：用于判断「已生成」是否是本次重新生成的结果 */
  baseline: QuestionStatus;
  sawGenerating: boolean;
}

interface QueryErrorStatusProps {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}

/** 查询失败的统一呈现：区分登录失效、无权限、内容不存在与一般错误 */
function QueryErrorStatus({ error, onRetry, retrying }: QueryErrorStatusProps) {
  if (isAuthExpiredError(error)) {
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

  if (isForbiddenError(error)) {
    return <ForbiddenStatus title="无权限" message={errorMessage(error)} />;
  }

  if (isNotFoundError(error)) {
    return (
      <ErrorStatus
        title="内容不存在"
        message={errorMessage(error)}
        onRetry={onRetry}
        retryLabel="刷新"
        retrying={retrying}
      />
    );
  }

  return (
    <ErrorStatus
      title="加载失败"
      message={errorMessage(error)}
      onRetry={onRetry}
      retryLabel="重试"
      retrying={retrying}
    />
  );
}

/**
 * 提问箱审核主界面：左侧问题列表、右侧详情。
 * 生成中与重新生成期间每 2 秒轮询一次，最长等待 30 秒。
 */
export function InboxPage() {
  const queryClient = useQueryClient();
  const isDesktop = useIsDesktop();
  const listQuery = useInboxList();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailQuery = useQuestionDetail(selectedId);
  const review = useReviewMutations();
  const [notice, setNotice] = useState<InboxNotice | null>(null);
  const [regen, setRegen] = useState<RegenerateState | null>(null);
  const { refresh } = review;

  const questions = listQuery.data?.questions ?? [];
  const awaitingReviewCount = listQuery.data?.awaiting_review ?? 0;
  const detailQuestion = detailQuery.data?.question ?? null;
  const detailAnswer = detailQuery.data?.answer ?? null;

  // 桌面端默认选中第一条待审核提问；移动端保持列表视图
  useEffect(() => {
    if (!isDesktop || questions.length === 0) {
      return;
    }
    if (selectedId !== null && questions.some((item) => item.id === selectedId)) {
      return;
    }
    const preferred =
      questions.find((item) => item.answer?.status === 'awaiting_review') ?? questions[0];
    setSelectedId(preferred.id);
  }, [isDesktop, questions, selectedId]);

  // 生成中间态与重新生成期间轮询收件箱、详情与待审核徽标
  const hasTransient =
    questions.some((item) => isTransientStatus(item.status)) ||
    (detailQuestion !== null && isTransientStatus(detailQuestion.status));
  const pollActive = hasTransient || regen !== null;

  useEffect(() => {
    if (!pollActive) {
      return;
    }
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
    }, INBOX_STATUS_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [pollActive, queryClient]);

  // 重新生成结果判定：状态变化或回答被重新写入即结束轮询
  useEffect(() => {
    if (regen === null) {
      return;
    }

    const question =
      questions.find((item) => item.id === regen.questionId) ??
      (detailQuestion?.id === regen.questionId ? detailQuestion : null);
    if (question === null) {
      return;
    }

    if (isTransientStatus(question.status)) {
      if (!regen.sawGenerating) {
        setRegen({ ...regen, sawGenerating: true });
      }
      return;
    }

    if (question.status === 'failed') {
      setRegen(null);
      setNotice({
        tone: 'error',
        title: '重新生成失败',
        message: 'AI 分身这次也没能起草出回答，可以再试一次。',
      });
      return;
    }

    if (question.status === 'awaiting_review') {
      const answerFresh =
        selectedId === regen.questionId &&
        detailAnswer !== null &&
        Date.parse(detailAnswer.updated_at) >= regen.startedAt - 1000;
      if (answerFresh || regen.sawGenerating || regen.baseline === 'failed') {
        setRegen(null);
        void refresh();
        setNotice({
          tone: 'info',
          title: '新的回答已生成',
          message: '内容仍需你确认后才会公开。',
        });
      }
      return;
    }

    setRegen(null);
  }, [regen, questions, detailQuestion, detailAnswer, selectedId, refresh]);

  // 轮询上限：30 秒后给出提示，不再继续等待
  useEffect(() => {
    if (regen === null) {
      return;
    }
    const remaining = Math.max(0, regen.startedAt + REGENERATE_TIMEOUT_MS - Date.now());
    const timer = window.setTimeout(() => {
      setRegen(null);
      setNotice({
        tone: 'warning',
        title: '生成还没有完成',
        message: '已经等待 30 秒，请稍后刷新查看最新状态。',
      });
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [regen]);

  const busy: ReviewBusyKind | null = review.publish.isPending
    ? 'publish'
    : review.edit.isPending
      ? review.edit.variables?.publish
        ? 'edit'
        : 'draft'
      : review.reject.isPending
        ? 'reject'
        : review.regenerate.isPending
          ? 'regenerate'
          : regen !== null
            ? 'regenerating'
            : null;

  function handlePublish(questionId: string) {
    setNotice(null);
    review.publish.mutate(questionId, {
      onSuccess: () =>
        setNotice({
          tone: 'info',
          title: '回答已发布',
          message: '它现在会出现在你的公开主页。',
        }),
      onError: (error) => setNotice(describeReviewError(error, '发布失败')),
    });
  }

  function handleReject(questionId: string) {
    setNotice(null);
    review.reject.mutate(questionId, {
      onSuccess: () =>
        setNotice({
          tone: 'info',
          title: '回答已拒绝',
          message: '它不会出现在公开主页，也不能再发布。',
        }),
      onError: (error) => setNotice(describeReviewError(error, '拒绝失败')),
    });
  }

  function handleEdit(input: EditAnswerInput) {
    setNotice(null);
    review.edit.mutate(input, {
      onSuccess: () =>
        setNotice(
          input.publish
            ? {
                tone: 'info',
                title: '修改后的回答已发布',
                message: '公开主页会显示你修改后的版本，AI 原文已保留。',
              }
            : {
                tone: 'info',
                title: '草稿已保存',
                message: '回答仍处于待审核状态，确认无误后再发布。',
              },
        ),
      onError: (error) =>
        setNotice(describeReviewError(error, input.publish ? '发布失败' : '保存草稿失败')),
    });
  }

  function handleRegenerate(questionId: string, baseline: QuestionStatus) {
    setNotice(null);
    review.regenerate.mutate(questionId, {
      onSuccess: () => {
        setRegen({
          questionId,
          startedAt: Date.now(),
          baseline,
          sawGenerating: false,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all });
      },
      onError: (error) => setNotice(describeReviewError(error, '重新生成失败')),
    });
  }

  function handleRefresh() {
    setNotice(null);
    void refresh();
  }

  const showDetail = selectedId !== null;

  return (
    <div>
      <PageHeader
        eyebrow="信箱 · 审核"
        title="提问箱审核"
        description="AI 分身起草的回答只有经过你确认才会公开。"
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={handleRefresh}
            loading={listQuery.isFetching}
          >
            刷新
          </Button>
        }
      />

      {notice ? (
        <div className="mt-4">
          <FormAlert tone={notice.tone} title={notice.title}>
            {notice.message}
          </FormAlert>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {notice.conflict ? (
              <Button variant="secondary" size="sm" onClick={handleRefresh}>
                刷新
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              知道了
            </Button>
          </div>
        </div>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-8">
        <section aria-label="问题列表" className={showDetail ? 'hidden lg:block' : 'block'}>
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-3">
            <h2 className="font-serif text-lg text-ink">收到的提问</h2>
            {listQuery.data ? (
              <p className="text-xs text-ink-faint">
                共 {questions.length} 条
                {awaitingReviewCount > 0 ? ` · ${awaitingReviewCount} 条待审核` : ''}
              </p>
            ) : null}
          </header>

          <div className="mt-1">
            {listQuery.isPending ? (
              <div className="mt-4">
                <LoadingStatus label="正在载入提问箱…" />
              </div>
            ) : listQuery.isError ? (
              <div className="mt-4">
                <QueryErrorStatus
                  error={listQuery.error}
                  onRetry={() => void listQuery.refetch()}
                  retrying={listQuery.isFetching}
                />
              </div>
            ) : questions.length === 0 ? (
              <div className="mt-4">
                <EmptyStatus
                  title="还没有人向你提问"
                  message="把你的专属链接发给别人，问题会出现在这里；AI 分身起草回答后，由你确认才会公开。"
                />
              </div>
            ) : (
              questions.map((question) => (
                <QuestionListItem
                  key={question.id}
                  question={question}
                  selected={question.id === selectedId}
                  onSelect={setSelectedId}
                />
              ))
            )}
          </div>
        </section>

        <section aria-label="问题详情" className={showDetail ? 'block' : 'hidden lg:block'}>
          {selectedId === null ? (
            <EmptyStatus
              title="选择一封来信"
              message="从左侧选择一条提问，查看 AI 起草的回答并决定是否公开。"
            />
          ) : detailQuery.isPending ? (
            <LoadingStatus label="正在载入问题详情…" />
          ) : detailQuery.isError ? (
            <QueryErrorStatus
              error={detailQuery.error}
              onRetry={() => void detailQuery.refetch()}
              retrying={detailQuery.isFetching}
            />
          ) : detailQuestion === null ? (
            <ErrorStatus
              title="内容不存在"
              message="这条提问已经不在你的提问箱里。"
              onRetry={() => void detailQuery.refetch()}
              retryLabel="刷新"
              retrying={detailQuery.isFetching}
            />
          ) : (
            <QuestionDetailPanel
              key={`${detailQuestion.id}:${detailAnswer?.id ?? 'none'}:${detailAnswer?.updated_at ?? ''}`}
              question={detailQuestion}
              answer={detailAnswer}
              busy={busy}
              onBack={() => setSelectedId(null)}
              onPublish={handlePublish}
              onReject={handleReject}
              onEdit={handleEdit}
              onRegenerate={handleRegenerate}
            />
          )}
        </section>
      </div>
    </div>
  );
}
