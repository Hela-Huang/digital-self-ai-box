import type { FormHTMLAttributes, ReactNode } from 'react';

/** 表单容器：统一字段间距，校验提示由浏览器以外的组件承担（noValidate） */
export function Form({ className = '', children, ...rest }: FormHTMLAttributes<HTMLFormElement>) {
  return (
    <form noValidate className={`flex flex-col gap-5 ${className}`} {...rest}>
      {children}
    </form>
  );
}

/** 表单操作区：移动端纵向堆叠，桌面端横向排列 */
export function FormActions({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-3 sm:flex-row sm:items-center ${className}`}>{children}</div>
  );
}

export type FormAlertTone = 'error' | 'warning' | 'info';

const ALERT_TONE_CLASSES: Record<FormAlertTone, string> = {
  error: 'border-l-danger bg-danger-soft',
  warning: 'border-l-warning bg-warning-soft',
  info: 'border-l-line-strong bg-paper-sunken',
};

const ALERT_TITLE_CLASSES: Record<FormAlertTone, string> = {
  error: 'text-danger',
  warning: 'text-warning',
  info: 'text-ink',
};

export interface FormAlertProps {
  tone?: FormAlertTone;
  title: string;
  children?: ReactNode;
}

/** 表单级提示：凭证错误、限流、网络异常等无法落到单个字段的问题 */
export function FormAlert({ tone = 'error', title, children }: FormAlertProps) {
  return (
    <div
      role="alert"
      className={`rounded-sm border border-l-2 border-line px-4 py-3 ${ALERT_TONE_CLASSES[tone]}`}
    >
      <p className={`text-sm font-medium ${ALERT_TITLE_CLASSES[tone]}`}>{title}</p>
      {children ? <p className="mt-1 text-sm text-ink-muted">{children}</p> : null}
    </div>
  );
}
