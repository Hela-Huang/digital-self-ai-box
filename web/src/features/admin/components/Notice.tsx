import type { ReactNode } from 'react';

export type NoticeTone = 'success' | 'warning' | 'error' | 'info';

const TONE_CLASSES: Record<NoticeTone, string> = {
  success: 'border-l-success bg-success-soft',
  warning: 'border-l-warning bg-warning-soft',
  error: 'border-l-danger bg-danger-soft',
  info: 'border-l-line-strong bg-paper-sunken',
};

const TITLE_CLASSES: Record<NoticeTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-danger',
  info: 'text-ink',
};

export interface NoticeProps {
  tone?: NoticeTone;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** 成功与信息类提示用 status，错误与警告用 alert */
  role?: 'status' | 'alert';
  className?: string;
}

/** 管理端操作反馈：成功 / 警告 / 失败 / 中性说明，只用设计令牌里的状态色 */
export function Notice({
  tone = 'info',
  title,
  children,
  action,
  role = tone === 'error' || tone === 'warning' ? 'alert' : 'status',
  className = '',
}: NoticeProps) {
  return (
    <div
      role={role}
      aria-live={role === 'alert' ? 'assertive' : 'polite'}
      className={`rounded-sm border border-l-2 border-line px-4 py-3 ${TONE_CLASSES[tone]} ${className}`}
    >
      <p className={`text-sm font-medium ${TITLE_CLASSES[tone]}`}>{title}</p>
      {children ? <div className="mt-1 text-sm text-ink-muted">{children}</div> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
