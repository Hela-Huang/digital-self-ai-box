import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ADMIN_INVITATION_COUNT_MAX,
  ADMIN_PAGE_SIZE,
  type AdminCreatedInvitation,
  type AdminInvitationItem,
} from '../../api/admin';
import { getFieldErrors } from '../../api/client';
import {
  Button,
  Card,
  EmptyStatus,
  Form,
  FormActions,
  Input,
  LoadingStatus,
  PageHeader,
} from '../../design';
import { copyText } from '../app/AppLayout';
import { StatusTagView } from '../inbox/QuestionListItem';
import { formatDateTime } from '../inbox/status';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CellNote, TableWrap, Td, Th } from './components/DataTable';
import { Notice } from './components/Notice';
import { Pagination } from './components/Pagination';
import { QueryErrorState } from './components/QueryErrorState';
import { describeAdminError, type AdminNotice } from './errors';
import { briefName, invitationStatusTag } from './labels';
import { useAdminInvitations, useCreateInvitations, useUpdateInvitationStatus } from './queries';

type CopyState = 'idle' | 'copied' | 'failed';

interface FieldErrors {
  count?: string;
  expiresAt?: string;
}

interface PendingAction {
  invitation: AdminInvitationItem;
  nextStatus: 'available' | 'disabled';
}

function isExpired(expiresAt: string | null): boolean {
  if (!expiresAt) {
    return false;
  }
  const time = new Date(expiresAt).getTime();
  return !Number.isNaN(time) && time < Date.now();
}

export function AdminInvitationsPage() {
  const [page, setPage] = useState(1);
  const [count, setCount] = useState('1');
  const [expiresAt, setExpiresAt] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [notice, setNotice] = useState<AdminNotice | null>(null);
  /** 明文邀请码只保存在组件状态里，刷新或离开页面即丢失 */
  const [created, setCreated] = useState<AdminCreatedInvitation[] | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const copyTimer = useRef<number | null>(null);

  const query = useAdminInvitations(page);
  const createInvitations = useCreateInvitations();
  const updateStatus = useUpdateInvitationStatus();

  useEffect(
    () => () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    },
    [],
  );

  function markCopied(state: CopyState) {
    setCopyState(state);
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
    }
    copyTimer.current = window.setTimeout(() => {
      setCopyState('idle');
      copyTimer.current = null;
    }, 2500);
  }

  async function handleCopy(text: string) {
    markCopied((await copyText(text)) ? 'copied' : 'failed');
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);

    const parsedCount = Number(count);
    const nextErrors: FieldErrors = {};
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > ADMIN_INVITATION_COUNT_MAX) {
      nextErrors.count = `数量必须是 1-${ADMIN_INVITATION_COUNT_MAX} 之间的整数`;
    }
    const trimmedExpires = expiresAt.trim();
    let expiresIso: string | null = null;
    if (trimmedExpires.length > 0) {
      const parsed = new Date(trimmedExpires);
      if (Number.isNaN(parsed.getTime())) {
        nextErrors.expiresAt = '请填写有效的日期';
      } else {
        expiresIso = parsed.toISOString();
      }
    }
    setFieldErrors(nextErrors);
    if (nextErrors.count || nextErrors.expiresAt) {
      return;
    }

    createInvitations.mutate(
      { count: parsedCount, expiresAt: expiresIso },
      {
        onSuccess: (invitations) => {
          setCreated(invitations);
          setCopyState('idle');
          setPage(1);
          setFieldErrors({});
          setNotice({
            tone: 'success',
            title: `已创建 ${invitations.length} 枚邀请码`,
            message: '明文邀请码只在下方展示一次，请立即复制保存。',
          });
        },
        onError: (error) => {
          const fields = getFieldErrors(error);
          setFieldErrors({
            count: fields.count,
            expiresAt: fields.expires_at,
          });
          if (!fields.count && !fields.expires_at) {
            setNotice(describeAdminError(error, '创建邀请码失败'));
          }
        },
      },
    );
  }

  function handleConfirm() {
    if (!pending) {
      return;
    }
    const { invitation, nextStatus } = pending;
    updateStatus.mutate(
      { invitationId: invitation.id, status: nextStatus },
      {
        onSuccess: () => {
          setPending(null);
          setNotice({
            tone: 'success',
            title: nextStatus === 'disabled' ? '已停用邀请码' : '已恢复邀请码',
            message:
              nextStatus === 'disabled'
                ? '该邀请码现在无法用于注册。'
                : '该邀请码现在可以用于注册。',
          });
        },
        onError: (error) => {
          setPending(null);
          setNotice(describeAdminError(error, '操作失败'));
        },
      },
    );
  }

  const invitations = query.data?.invitations ?? [];
  const total = query.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="邀请码管理"
        description="创建、查看与停用邀请码。数据库只保存邀请码的哈希，明文仅在创建时展示一次。"
      />

      <Card className="mt-6">
        <Form onSubmit={handleCreate}>
          <div className="grid gap-5 sm:grid-cols-2">
            <Input
              label="数量"
              name="count"
              type="number"
              inputMode="numeric"
              min={1}
              max={ADMIN_INVITATION_COUNT_MAX}
              step={1}
              required
              value={count}
              onChange={(event) => setCount(event.target.value)}
              error={fieldErrors.count}
              hint={`一次最多 ${ADMIN_INVITATION_COUNT_MAX} 枚`}
            />
            <Input
              label="有效期（选填）"
              name="expires_at"
              type="date"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
              error={fieldErrors.expiresAt}
              hint="留空表示长期有效"
            />
          </div>
          <FormActions>
            <Button type="submit" loading={createInvitations.isPending}>
              创建邀请码
            </Button>
          </FormActions>
        </Form>
      </Card>

      {created ? (
        <section aria-labelledby="created-codes-heading" className="mt-6">
          <Notice tone="warning" title="明文仅此一次展示，请立即保存">
            关闭或刷新页面后无法再次查看明文邀请码，数据库只保存其哈希值。
          </Notice>

          <div className="mt-4 rounded-md border border-line-strong bg-paper-raised p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="created-codes-heading" className="font-serif text-lg text-ink">
                新建的邀请码（{created.length} 枚）
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <span aria-live="polite" className="text-xs text-ink-muted">
                  {copyState === 'copied'
                    ? '已复制'
                    : copyState === 'failed'
                      ? '复制失败，请手动选中复制'
                      : ''}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCopy(created.map((item) => item.code).join('\n'))}
                >
                  一键复制全部
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setCreated(null)}>
                  我已保存
                </Button>
              </div>
            </div>

            <ul className="mt-4 divide-y divide-line border-t border-line">
              {created.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2"
                >
                  <code className="font-mono text-sm break-all text-ink">{item.code}</code>
                  <span className="text-xs text-ink-faint">
                    {item.expires_at ? `有效期至 ${formatDateTime(item.expires_at)}` : '长期有效'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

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
          <LoadingStatus label="正在载入邀请码列表…" />
        ) : query.isError ? (
          <QueryErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            title="邀请码列表加载失败"
          />
        ) : invitations.length === 0 ? (
          <EmptyStatus
            title="还没有任何邀请码"
            message="在上方填写数量后点「创建邀请码」，明文会在页面上展示一次。"
          />
        ) : (
          <TableWrap label="邀请码列表" minWidthClass="min-w-[52rem]">
            <thead>
              <tr>
                <Th>状态</Th>
                <Th>有效期</Th>
                <Th>使用者</Th>
                <Th>使用时间</Th>
                <Th>创建者</Th>
                <Th>创建时间</Th>
                <Th align="right">操作</Th>
              </tr>
            </thead>
            <tbody>
              {invitations.map((invitation) => (
                <tr key={invitation.id}>
                  <Td className="whitespace-nowrap">
                    <StatusTagView tag={invitationStatusTag(invitation.status)} />
                    <CellNote>{invitation.id}</CellNote>
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {invitation.expires_at ? formatDateTime(invitation.expires_at) : '长期有效'}
                    {isExpired(invitation.expires_at) ? (
                      <CellNote>已过期</CellNote>
                    ) : null}
                  </Td>
                  <Td>
                    {invitation.used_by ? (
                      <>
                        <span className="text-sm">{briefName(invitation.used_by)}</span>
                        <CellNote>@{invitation.used_by.username}</CellNote>
                      </>
                    ) : (
                      <span className="text-xs text-ink-faint">—</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {invitation.used_at ? formatDateTime(invitation.used_at) : '—'}
                  </Td>
                  <Td>
                    {invitation.created_by ? (
                      <>
                        <span className="text-sm">{briefName(invitation.created_by)}</span>
                        <CellNote>@{invitation.created_by.username}</CellNote>
                      </>
                    ) : (
                      <span className="text-xs text-ink-faint">—</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {formatDateTime(invitation.created_at)}
                  </Td>
                  <Td align="right">
                    {invitation.status === 'used' ? (
                      <span className="text-xs text-ink-faint">已使用，不可操作</span>
                    ) : invitation.status === 'disabled' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setPending({ invitation, nextStatus: 'available' })}
                      >
                        恢复
                      </Button>
                    ) : (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => setPending({ invitation, nextStatus: 'disabled' })}
                      >
                        停用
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
          label="邀请码列表分页"
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        title={pending?.nextStatus === 'disabled' ? '确认停用该邀请码？' : '确认恢复该邀请码？'}
        description={
          pending ? (
            pending.nextStatus === 'disabled' ? (
              <>停用后该邀请码无法用于注册，操作记录会写入操作日志。</>
            ) : (
              <>恢复后该邀请码可以继续用于注册，操作记录会写入操作日志。</>
            )
          ) : null
        }
        confirmLabel={pending?.nextStatus === 'disabled' ? '确认停用' : '确认恢复'}
        tone={pending?.nextStatus === 'disabled' ? 'danger' : 'primary'}
        loading={updateStatus.isPending}
        onConfirm={handleConfirm}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
