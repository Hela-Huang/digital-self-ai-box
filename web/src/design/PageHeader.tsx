import type { ReactNode } from 'react';

export interface PageProps {
  children: ReactNode;
  /** 内容区最大宽度，默认适合表单与阅读的窄栏 */
  width?: 'narrow' | 'wide';
  className?: string;
}

/** 页面容器：纸面底色 + 留白，移动端优先保证可操作 */
export function Page({ children, width = 'narrow', className = '' }: PageProps) {
  const maxWidth = width === 'wide' ? 'max-w-4xl' : 'max-w-md';
  return (
    <main className={`min-h-screen bg-paper px-4 py-8 sm:px-6 sm:py-14 ${className}`}>
      <div className={`mx-auto w-full ${maxWidth}`}>{children}</div>
    </main>
  );
}

export interface PageHeaderProps {
  /** 标题上方的小字标签，仿信笺抬头的编号行 */
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** 页面标题区：左对齐衬线标题 + 细线收尾，不使用居中大标题模板 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className = '',
}: PageHeaderProps) {
  return (
    <header className={`border-b border-line pb-5 ${className}`}>
      {eyebrow ? (
        <p className="text-xs tracking-[0.24em] text-ink-faint uppercase">{eyebrow}</p>
      ) : null}
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="font-serif text-2xl text-ink sm:text-3xl">{title}</h1>
        {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
      </div>
      {description ? <p className="mt-2 text-sm text-ink-muted">{description}</p> : null}
    </header>
  );
}
