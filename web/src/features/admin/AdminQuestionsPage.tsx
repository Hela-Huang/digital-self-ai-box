import { useState } from 'react';
import { ADMIN_PAGE_SIZE, type AdminQuestionItem } from '../../api/admin';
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
import { briefName, excerpt, questionStatusTag } from './labels';
import { useAdminQuestions, useDeleteQuestion } from './queries';

export function AdminQuestionsPage() {
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [pending, setPending] = useState<AdminQuestionItem | null>(null);
  const [notice, setNotice] = useState<AdminNotice | null>(null);

  const query = useAdminQuestions(page, keyword);
  const deleteQuestion = useDeleteQuestion();

  function handleSearch(next: string) {
    setKeyword(next);
    setPage(1);
  }

  function handleConfirm() {
    if (!pending) {
      return;
    }
    const target = pending;
    deleteQuestion.mutate(target.id, {
      onSuccess: () => {
        setPending(null);
        setNotice({
          tone: 'success',
          title: '已删除问题',
          message: '该问题已标记为删除，公开主页与箱主收件箱都不再展示。',
        });
      },
      onError: (error) => {
        setPending(null);
        setNotice(describeAdminError(error, '删除失败'));
      },
    });
  }

  const questions = query.data?.questions ?? [];
  const total = query.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="问题管理"
        description="查看全部提问，对违规内容执行删除。删除后公开主页与箱主收件箱都不再展示。"
      />

      <div className="mt-6">
        <SearchField
          label="搜索问题内容或箱主"
          placeholder="输入问题内容、箱主账号或昵称的一部分"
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
          <LoadingStatus label="正在载入问题列表…" />
        ) : query.isError ? (
          <QueryErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            title="问题列表加载失败"
          />
        ) : questions.length === 0 ? (
          <EmptyStatus
            title={keyword.length > 0 ? '没有匹配的问题' : '还没有任何问题'}
            message={
              keyword.length > 0
                ? '可以换一个关键词，或点「清除」查看全部问题。'
                : '有人提问后，问题会出现在这里。'
            }
          />
        ) : (
          <TableWrap label="问题列表" minWidthClass="min-w-[52rem]">
            <thead>
              <tr>
                <Th>问题内容</Th>
                <Th>匿名</Th>
                <Th>状态</Th>
                <Th>箱主</Th>
                <Th>提问者</Th>
                <Th>提问时间</Th>
                <Th align="right">操作</Th>
              </tr>
            </thead>
            <tbody>
              {questions.map((question) => (
                <tr key={question.id}>
                  <Td className="max-w-[22rem]">
                    <p className="text-sm break-words text-ink" title={question.content}>
                      {excerpt(question.content, 70)}
                    </p>
                    <CellNote>{question.id}</CellNote>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {question.is_anonymous ? (
                      <StatusTagView tag={{ label: '匿名', tone: 'muted' }} />
                    ) : (
                      <span className="text-xs text-ink-faint">实名</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    <StatusTagView tag={questionStatusTag(question.status)} />
                  </Td>
                  <Td>
                    <span className="text-sm">{briefName(question.owner)}</span>
                    <CellNote>@{question.owner.username}</CellNote>
                  </Td>
                  <Td>
                    {question.asker ? (
                      <>
                        <span className="text-sm">{briefName(question.asker)}</span>
                        <CellNote>@{question.asker.username}</CellNote>
                      </>
                    ) : (
                      <span className="text-xs text-ink-faint">匿名提问</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {formatDateTime(question.created_at)}
                  </Td>
                  <Td align="right">
                    {question.status === 'deleted' ? (
                      <span className="text-xs text-ink-faint">已删除</span>
                    ) : (
                      <Button variant="danger" size="sm" onClick={() => setPending(question)}>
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
          label="问题列表分页"
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title="确认删除该问题？"
        description={
          pending ? (
            <>
              删除后该问题不再出现在公开主页，箱主收件箱也不再展示；箱主无法再对其执行审核操作。
              删除记录会写入操作日志。
              <span className="mt-2 block break-words text-ink">{excerpt(pending.content, 120)}</span>
            </>
          ) : null
        }
        confirmLabel="确认删除"
        tone="danger"
        loading={deleteQuestion.isPending}
        onConfirm={handleConfirm}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
