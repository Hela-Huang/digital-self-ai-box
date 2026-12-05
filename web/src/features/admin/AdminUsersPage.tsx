import { useState } from 'react';
import { ADMIN_PAGE_SIZE, type AdminUserItem } from '../../api/admin';
import { Button, EmptyStatus, LoadingStatus, PageHeader } from '../../design';
import { useAuth } from '../auth/queries';
import { StatusTagView } from '../inbox/QuestionListItem';
import { formatDateTime } from '../inbox/status';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CellNote, TableWrap, Td, Th } from './components/DataTable';
import { Notice } from './components/Notice';
import { Pagination } from './components/Pagination';
import { QueryErrorState } from './components/QueryErrorState';
import { SearchField } from './components/SearchField';
import { describeAdminError, type AdminNotice } from './errors';
import { briefName, roleTag, userStatusTag } from './labels';
import { useAdminUsers, useUpdateUserStatus } from './queries';

interface PendingAction {
  user: AdminUserItem;
  nextStatus: 'active' | 'restricted';
}

export function AdminUsersPage() {
  const { user: currentUser } = useAuth();
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [notice, setNotice] = useState<AdminNotice | null>(null);

  const query = useAdminUsers(page, keyword);
  const updateStatus = useUpdateUserStatus();

  function handleSearch(next: string) {
    setKeyword(next);
    setPage(1);
  }

  function handleConfirm() {
    if (!pending) {
      return;
    }
    const { user, nextStatus } = pending;
    updateStatus.mutate(
      { userId: user.id, status: nextStatus },
      {
        onSuccess: () => {
          setPending(null);
          setNotice({
            tone: 'success',
            title: nextStatus === 'restricted' ? '已限制账号' : '已恢复账号',
            message: `${briefName(user)}（@${user.username}）现在${
              nextStatus === 'restricted' ? '无法执行受限操作' : '可以正常使用'
            }。`,
          });
        },
        onError: (error) => {
          setPending(null);
          setNotice(describeAdminError(error, '操作失败'));
        },
      },
    );
  }

  const users = query.data?.users ?? [];
  const total = query.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="用户管理"
        description="查看全部账号，对违规账号执行限制或恢复。限制后该账号无法执行提问、发布等受限操作。"
      />

      <div className="mt-6">
        <SearchField
          label="搜索账号或昵称"
          placeholder="输入账号或昵称的一部分"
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
          <LoadingStatus label="正在载入用户列表…" />
        ) : query.isError ? (
          <QueryErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            title="用户列表加载失败"
          />
        ) : users.length === 0 ? (
          <EmptyStatus
            title={keyword.length > 0 ? '没有匹配的账号' : '还没有任何账号'}
            message={
              keyword.length > 0
                ? '可以换一个关键词，或点「清除」查看全部账号。'
                : '用户注册后会出现在这里。'
            }
          />
        ) : (
          <TableWrap label="用户列表">
            <thead>
              <tr>
                <Th>账号</Th>
                <Th>昵称</Th>
                <Th>角色</Th>
                <Th>状态</Th>
                <Th>注册时间</Th>
                <Th align="right">收到问题</Th>
                <Th align="right">回答数</Th>
                <Th align="right">操作</Th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const isSelf = currentUser?.id === user.id;
                return (
                  <tr key={user.id}>
                    <Td>
                      <span className="font-mono text-sm break-all">{user.username}</span>
                      {isSelf ? <CellNote>当前登录账号</CellNote> : null}
                    </Td>
                    <Td>{user.nickname || '—'}</Td>
                    <Td className="whitespace-nowrap">
                      <StatusTagView tag={roleTag(user.role)} />
                    </Td>
                    <Td className="whitespace-nowrap">
                      <StatusTagView tag={userStatusTag(user.status)} />
                    </Td>
                    <Td className="whitespace-nowrap text-sm text-ink-muted">
                      {formatDateTime(user.created_at)}
                    </Td>
                    <Td align="right" className="text-sm text-ink-muted">
                      {user.question_count}
                    </Td>
                    <Td align="right" className="text-sm text-ink-muted">
                      {user.answer_count}
                    </Td>
                    <Td align="right">
                      {isSelf ? (
                        <span className="text-xs text-ink-faint">不能修改自己的账号状态</span>
                      ) : user.status === 'restricted' ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setPending({ user, nextStatus: 'active' })}
                        >
                          恢复账号
                        </Button>
                      ) : (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setPending({ user, nextStatus: 'restricted' })}
                        >
                          限制账号
                        </Button>
                      )}
                    </Td>
                  </tr>
                );
              })}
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
          label="用户列表分页"
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title={pending?.nextStatus === 'restricted' ? '确认限制该账号？' : '确认恢复该账号？'}
        description={
          pending ? (
            pending.nextStatus === 'restricted' ? (
              <>
                账号 <span className="font-mono">{pending.user.username}</span>{' '}
                将被限制，限制后无法提问、发布回答等受限操作。限制记录会写入操作日志。
              </>
            ) : (
              <>
                账号 <span className="font-mono">{pending.user.username}</span>{' '}
                将恢复正常，可以继续提问与发布回答。恢复记录会写入操作日志。
              </>
            )
          ) : null
        }
        confirmLabel={pending?.nextStatus === 'restricted' ? '确认限制' : '确认恢复'}
        tone={pending?.nextStatus === 'restricted' ? 'danger' : 'primary'}
        loading={updateStatus.isPending}
        onConfirm={handleConfirm}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
