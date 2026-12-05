import type { ReactNode } from 'react';

/**
 * 管理端表格：细线 + 留白，不使用斑马纹、卡片阴影或任何装饰性背景。
 * 窄屏下容器横向滚动，页面本身不破版。
 */
export function TableWrap({
  children,
  label,
  minWidthClass = 'min-w-[44rem]',
}: {
  children: ReactNode;
  label: string;
  minWidthClass?: string;
}) {
  return (
    <div className="overflow-x-auto border-y border-line">
      <table className={`w-full border-collapse text-left text-sm ${minWidthClass}`}>
        <caption className="sr-only">{label}</caption>
        {children}
      </table>
    </div>
  );
}

export function Th({
  children,
  className = '',
  align = 'left',
}: {
  children: ReactNode;
  className?: string;
  align?: 'left' | 'right';
}) {
  return (
    <th
      scope="col"
      className={`border-b border-line px-3 py-3 text-xs font-medium whitespace-nowrap text-ink-faint ${
        align === 'right' ? 'text-right' : 'text-left'
      } ${className}`}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  className = '',
  align = 'left',
}: {
  children: ReactNode;
  className?: string;
  align?: 'left' | 'right';
}) {
  return (
    <td
      className={`border-b border-line px-3 py-3 align-top text-ink ${
        align === 'right' ? 'text-right' : 'text-left'
      } ${className}`}
    >
      {children}
    </td>
  );
}

/** 单元格里的次要说明文字 */
export function CellNote({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-xs text-ink-faint">{children}</p>;
}
