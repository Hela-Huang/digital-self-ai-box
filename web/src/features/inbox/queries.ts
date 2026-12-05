import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  editAnswer,
  fetchInbox,
  fetchInboxSummary,
  fetchQuestionDetail,
  publishAnswer,
  regenerateAnswer,
  rejectAnswer,
  type EditAnswerInput,
} from '../../api/inbox';
import { queryKeys } from '../../api/queryKeys';

/** 待审核数量轮询间隔：15 秒 */
export const INBOX_SUMMARY_POLL_INTERVAL_MS = 15_000;

/** 生成中间态（排队中 / 生成中）与重新生成后的轮询间隔：2 秒 */
export const INBOX_STATUS_POLL_INTERVAL_MS = 2_000;

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
  };
}

function getDocumentVisible(): boolean {
  return document.visibilityState === 'visible';
}

/** 页面是否可见；用于在标签页隐藏时暂停轮询 */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, getDocumentVisible, () => true);
}

/** 页面从隐藏恢复可见时立即刷新一次 */
function useVisibleRefetch(visible: boolean, refetch: () => void): void {
  const wasVisible = useRef(visible);

  useEffect(() => {
    if (visible && !wasVisible.current) {
      refetch();
    }
    wasVisible.current = visible;
  }, [visible, refetch]);
}

/**
 * 待审核数量：页面隐藏时暂停轮询，恢复可见时立即刷新一次。
 * 查询失败不影响布局展示，徽标沿用上一次成功结果。
 */
export function useInboxSummary() {
  const visible = useDocumentVisible();
  const query = useQuery({
    queryKey: queryKeys.inbox.summary(),
    queryFn: fetchInboxSummary,
    refetchInterval: visible ? INBOX_SUMMARY_POLL_INTERVAL_MS : false,
  });
  const { refetch } = query;

  useVisibleRefetch(visible, () => {
    void refetch();
  });

  return query;
}

/** 收件箱列表：含生成状态、审核状态与待审核数量；同样每 15 秒轮询一次 */
export function useInboxList() {
  const visible = useDocumentVisible();
  const query = useQuery({
    queryKey: queryKeys.inbox.list(),
    queryFn: fetchInbox,
    refetchInterval: visible ? INBOX_SUMMARY_POLL_INTERVAL_MS : false,
  });
  const { refetch } = query;

  useVisibleRefetch(visible, () => {
    void refetch();
  });

  return query;
}

/** 问题详情与回答全文；仅在选中某条问题时请求 */
export function useQuestionDetail(questionId: string | null) {
  return useQuery({
    queryKey: queryKeys.inbox.question(questionId ?? ''),
    queryFn: () => {
      if (questionId === null) {
        throw new Error('缺少问题 ID');
      }
      return fetchQuestionDetail(questionId);
    },
    enabled: questionId !== null,
  });
}

/**
 * 审核写操作。成功后刷新收件箱、详情、待审核徽标与公开主页缓存，
 * 保证界面与公开主页看到的是同一份最新状态。
 */
export function useReviewMutations() {
  const queryClient = useQueryClient();

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.public.all }),
    ]);
  }, [queryClient]);

  const publish = useMutation({ mutationFn: publishAnswer, onSuccess: refresh });
  const edit = useMutation({
    mutationFn: (input: EditAnswerInput) => editAnswer(input),
    onSuccess: refresh,
  });
  const reject = useMutation({ mutationFn: rejectAnswer, onSuccess: refresh });
  // 重新生成是异步任务：状态由页面轮询，不在这里等待
  const regenerate = useMutation({ mutationFn: regenerateAnswer });

  return { publish, edit, reject, regenerate, refresh };
}
