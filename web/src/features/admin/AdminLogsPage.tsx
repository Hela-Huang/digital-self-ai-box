import { useState } from 'react';
import { ADMIN_PAGE_SIZE } from '../../api/admin';
import { EmptyStatus, LoadingStatus, PageHeader } from '../../design';
import { formatDateTime } from '../inbox/status';
import { CellNote, TableWrap, Td, Th } from './components/DataTable';
import { Pagination } from './components/Pagination';
import { QueryErrorState } from './components/QueryErrorState';
import { actionLabel, briefName, parseDetail, targetTypeLabel } from './labels';
import { useAdminLogs } from './queries';

/** detail：解析成功按键值展示，解析失败原样显示 */
function LogDetail({ detail }: { detail: string | null }) {
  const entries = parseDetail(detail);

  if (entries === null) {
    return detail ? (
      <p className="text-sm break-all text-ink-muted">{detail}</p>
    ) : (
      <span className="text-xs text-ink-faint">—</span>
    );
  }

  return (
    <dl className="space-y-1">
      {entries.map((entry) => (
        <div key={entry.key} className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-xs text-ink-faint">{entry.label}</dt>
          <dd className="text-sm break-all text-ink">{entry.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AdminLogsPage() {
  const [page, setPage] = useState(1);
  const query = useAdminLogs(page);

  const logs = query.data?.logs ?? [];
  const total = query.data?.total ?? 0;

  return (
    <div>
      <PageHeader
        title="操作日志"
        description="管理员操作与关键业务操作全部留痕，按时间倒序展示操作人、动作、对象与详情。"
      />

      <div className="mt-6">
        {query.isPending ? (
          <LoadingStatus label="正在载入操作日志…" />
        ) : query.isError ? (
          <QueryErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            title="操作日志加载失败"
          />
        ) : logs.length === 0 ? (
          <EmptyStatus
            title="还没有任何操作记录"
            message="管理员执行限制账号、删除内容、创建或停用邀请码后，记录会出现在这里。"
          />
        ) : (
          <TableWrap label="操作日志" minWidthClass="min-w-[52rem]">
            <thead>
              <tr>
                <Th>操作人</Th>
                <Th>动作</Th>
                <Th>对象类型</Th>
                <Th>对象 ID</Th>
                <Th>详情</Th>
                <Th>时间</Th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <Td>
                    {log.operator ? (
                      <>
                        <span className="text-sm">{briefName(log.operator)}</span>
                        <CellNote>@{log.operator.username}</CellNote>
                      </>
                    ) : (
                      <span className="text-xs text-ink-faint">系统</span>
                    )}
                  </Td>
                  <Td>
                    <span className="text-sm">{actionLabel(log.action)}</span>
                    <CellNote>{log.action}</CellNote>
                  </Td>
                  <Td className="text-sm">{targetTypeLabel(log.target_type)}</Td>
                  <Td>
                    {log.target_id ? (
                      <span className="font-mono text-xs break-all text-ink-muted">
                        {log.target_id}
                      </span>
                    ) : (
                      <span className="text-xs text-ink-faint">—</span>
                    )}
                  </Td>
                  <Td className="max-w-[18rem]">
                    <LogDetail detail={log.detail} />
                  </Td>
                  <Td className="whitespace-nowrap text-sm text-ink-muted">
                    {formatDateTime(log.created_at)}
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
          label="操作日志分页"
        />
      ) : null}
    </div>
  );
}
