import type { HTMLAttributes, ReactNode } from 'react';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'section' | 'div' | 'article' | 'aside';
  children: ReactNode;
}

/** 纸面容器：一页信笺的最小单位，细线 + 极轻阴影 */
export function Card({ as: Component = 'section', className = '', children, ...rest }: CardProps) {
  return (
    <Component
      className={`rounded-md border border-line bg-paper-raised p-5 shadow-paper sm:p-6 ${className}`}
      {...rest}
    >
      {children}
    </Component>
  );
}

/** 细线分隔；dashed 用于「裁切线」语义（如摘要与正文的分隔） */
export function Divider({ dashed = false, className = '' }: { dashed?: boolean; className?: string }) {
  return (
    <hr className={`border-t border-line ${dashed ? 'border-dashed' : ''} ${className}`} />
  );
}
