import { useState } from 'react';
import { ADMIN_PAGE_SIZE, type AdminAnswerItem } from '../../api/admin';
import { Button, EmptyStatus, LoadingStatus, PageHeader } from '../../design';
import { StatusTagView } from '../inbox/QuestionListItem';
import { formatDateTime } from '../inbox/status';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CellNote, TableWrap, Td, Th } from './components/DataTable';
import { Notice } from './components/Notice';
import { Pagination } from './components/Pagination';
import { QueryErrorState } from './components/QueryErrorState';
import { SearchField } from './components/SearchField';
import { describeAdminError, type AdminNotice } from './errors';
import { answerStatusTag, briefName, excerpt } from './labels';
import { useAdminAnswers, useDeleteAnswer } from './queries';

export function AdminAnswersPage() {
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [pending, setPending] = useState<AdminAnswerItem | null>(null);
  const [notice, setNotice] = useState<AdminNotice | null>(null);

  const query = useAdminAnswers(page, keyword);
  const deleteAnswer = useDeleteAnswer();

  function handleSearch(next: string) {
    setKeyword(next);
    setPage(1);
  }

  function handleConfirm() {
    if (!pending) {
      return;
    }
    const target = pending;
    deleteAnswer.mutate(target.id, {
      onSuccess: () => {
        setPending(null);
        setNotice({
          tone: 'success',
          title: '已删除回答',
          message: '该回答已标记为删除，公开主页不再展示，箱主也无法再审核。',
        });
      },
      onError: (error) => {
        setPending(null);
        setNotice(describeAdminError(error, '删除失败'));
      },
    });
  }

  const answers = query.data?.answers ?? [];
  const total = query.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="回答管理"
        description="查看全部回答（含 AI 原文与最终发布内容），对违规内容执行删除。删除后公开主页不再展示。"
      />

      <div className="mt-6">
        <SearchField
          label="搜索问题内容、回答内容或箱主"
          placeholder="输入问题、AI 原文、最终内容或箱主的一部分"
          value={keyword}
          onSubmit={handleSearch}
        />
      </div>

      {notice ? (
        <Notice
          tone={notice.tone}
          title={notice.title}
          className="mt-6"
          action={
            notice.conflict ? (
              <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
                刷新列表
              </Button>
            ) : undefined
          }
        >
          {notice.message}
        </Notice>
      ) : null}

      <div className="mt-6">
        {query.isPending ? (
          <LoadingStatus label="正在载入回答列表…" />
        ) : query.isError ? (
          <QueryErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            title="回答列表加载失败"
          />
        ) : answers.length === 0 ? (
          <EmptyStatus
            title={keyword.length > 0 ? '没有匹配的回答' : '还没有任何回答'}
            message={
              keyword.length > 0
                ? '可以换一个关键词，或点「清除」查看全部回答。'
                : 'AI 生成回答后会出现在这里。'
            }
          />
        ) : (
          <TableWrap label="回答列表" minWidthClass="min-w-[60rem]">
            <thead>
              <tr>
                <Th>问题内容</Th>
                <Th>箱主</Th>
                <Th>状态</Th>
                <Th>AI 原文</Th>
                <Th>最终内容</Th>
                <Th>发布时间</Th>
                <Th align="right">操作</Th>
              </tr>
            </thead>
            <tbody>
              {answers.map((answer) => (
                <tr key={answer.id}>
                  <Td className="max-w-[16rem]">
                    <p className="text-sm break-words text-ink" title={answer.question_content}>
                      {excerpt(answer.question_content, 50)}
                    </p>
                    <CellNote>{answer.id}</CellNote>
                  </Td>
                  <Td>
                    <span className="text-sm">{briefName(answer.owner)}</span>
                    <CellNote>@{answer.owner.username}</CellNote>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <StatusTagView tag={answerStatusTag(answer.status)} />
                  </Td>
                  <Td className="max-w-[16rem]">
                    <p className="text-sm break-words text-ink-muted" title={answer.ai_content ?? ''}>
                      {excerpt(answer.ai_content, 50)}
                    </p>
                  </Td>
                  <Td className="max-w-[16rem]">
                    <p
                      className="text-sm break-words text-ink"
                      title={answer.final_content ?? ''}
                    >
                      {excerpt(answer.final_content, 50)}
                    </p>
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {answer.published_at ? formatDateTime(answer.published_at) : '未发布'}
                  </Td>
                  <Td align="right">
                    {answer.status === 'deleted' ? (
                      <span className="text-xs text-ink-faint">已删除</span>
                    ) : (
                      <Button variant="danger" size="sm" onClick={() => setPending(answer)}>
                        删除
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </div>

      {!query.isPending && !query.isError ? (
        <Pagination
          page={page}
          pageSize={ADMIN_PAGE_SIZE}
          total={total}
          isFetching={query.isFetching}
          onPageChange={setPage}
          label="回答列表分页"
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title="确认删除该回答？"
        description={
          pending ? (
            <>
              删除后该回答不再出现在公开主页，箱主也无法再审核。AI 原文与最终内容会保留在数据库中，
              删除记录会写入操作日志。
              <span className="mt-2 block break-words text-ink">
                {excerpt(pending.final_content ?? pending.ai_content, 120)}
              </span>
            </>
          ) : null
        }
        confirmLabel="确认删除"
        tone="danger"
        loading={deleteAnswer.isPending}
        onConfirm={handleConfirm}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
