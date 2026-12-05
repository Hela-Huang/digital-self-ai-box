import type { ReactNode } from 'react';
import { Button } from './Button';

type StatusTone = 'neutral' | 'danger' | 'warning';

const TONE_CLASSES: Record<StatusTone, string> = {
  neutral: 'border-l-line-strong',
  danger: 'border-l-danger',
  warning: 'border-l-warning',
};

const LABEL_TONE_CLASSES: Record<StatusTone, string> = {
  neutral: 'text-ink',
  danger: 'text-danger',
  warning: 'text-warning',
};

interface StatusShellProps {
  tone: StatusTone;
  label: string;
  role?: 'status' | 'alert';
  children?: ReactNode;
  action?: ReactNode;
}

function StatusShell({ tone, label, role = 'status', children, action }: StatusShellProps) {
  return (
    <div
      role={role}
      className={`border-y border-l-2 border-line bg-paper-raised px-4 py-4 ${TONE_CLASSES[tone]}`}
    >
      <p className={`text-sm font-medium ${LABEL_TONE_CLASSES[tone]}`}>{label}</p>
      {children ? <div className="mt-1.5 text-sm text-ink-muted">{children}</div> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export interface LoadingStatusProps {
  label?: string;
}

export function LoadingStatus({ label = '加载中…' }: LoadingStatusProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 border-y border-line bg-paper-raised px-4 py-4 text-sm text-ink-muted"
    >
      <span
        aria-hidden="true"
        className="size-4 shrink-0 animate-spin rounded-full border-2 border-ink-faint border-t-transparent"
      />
      <span>{label}</span>
    </div>
  );
}

export interface ErrorStatusProps {
  title?: string;
  message?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
}

export function ErrorStatus({
  title = '加载失败',
  message,
  onRetry,
  retryLabel = '重试',
  retrying = false,
}: ErrorStatusProps) {
  return (
    <StatusShell
      tone="danger"
      role="alert"
      label={title}
      action={
        onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry} loading={retrying}>
            {retryLabel}
          </Button>
        ) : undefined
      }
    >
      {message}
    </StatusShell>
  );
}

export interface EmptyStatusProps {
  title?: string;
  message?: ReactNode;
  action?: ReactNode;
}

export function EmptyStatus({ title = '暂无内容', message, action }: EmptyStatusProps) {
  return (
    <StatusShell tone="neutral" label={title} action={action}>
      {message}
    </StatusShell>
  );
}

export interface ForbiddenStatusProps {
  title?: string;
  message?: ReactNode;
  action?: ReactNode;
}

export function ForbiddenStatus({
  title = '无权限',
  message = '你没有权限查看这部分内容。',
  action,
}: ForbiddenStatusProps) {
  return (
    <StatusShell tone="warning" role="alert" label={title} action={action}>
      {message}
    </StatusShell>
  );
}
