import { Button } from '../../../design';

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  isFetching: boolean;
  onPageChange: (page: number) => void;
  label: string;
}

/** 列表分页：页码信息 + 上一页 / 下一页；只在多于一页时渲染 */
export function Pagination({
  page,
  pageSize,
  total,
  isFetching,
  onPageChange,
  label,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) {
    return total > 0 ? (
      <p aria-live="polite" className="border-t border-line py-3 text-sm text-ink-muted">
        共 {total} 条
      </p>
    ) : null;
  }

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-4"
    >
      <p aria-live="polite" className="text-sm text-ink-muted">
        第 {page} / {totalPages} 页 · 共 {total} 条{isFetching ? ' · 正在载入…' : ''}
      </p>
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={page <= 1 || isFetching}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          上一页
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page >= totalPages || isFetching}
          onClick={() => onPageChange(page + 1)}
        >
          下一页
        </Button>
      </div>
    </nav>
  );
}
