import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

export type InputTone = 'default' | 'success' | 'danger';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** 输入框下方的常驻说明文字 */
  hint?: ReactNode;
  /** 字段级错误，落在输入框正下方 */
  error?: string;
  tone?: InputTone;
  containerClassName?: string;
}

const TONE_CLASSES: Record<InputTone, string> = {
  default: 'border-line-strong focus:border-accent',
  success: 'border-success',
  danger: 'border-danger',
};

export function Input({
  label,
  hint,
  error,
  tone = 'default',
  required,
  className = '',
  containerClassName = '',
  id,
  ...rest
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');

  return (
    <div className={`flex flex-col ${containerClassName}`}>
      <label htmlFor={inputId} className="text-sm text-ink">
        {label}
        {required ? <span className="ml-1 text-danger">*</span> : null}
      </label>
      <input
        id={inputId}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={`mt-2 min-h-11 w-full rounded-sm border bg-paper-raised px-3 text-base text-ink placeholder:text-ink-faint transition-colors ${TONE_CLASSES[tone]} ${className}`}
        {...rest}
      />
      {error ? (
        <p id={errorId} role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {hint ? (
        <div id={hintId} className="mt-2 text-sm text-ink-faint">
          {hint}
        </div>
      ) : null}
    </div>
  );
}
