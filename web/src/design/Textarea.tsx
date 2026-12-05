import { useId, type ReactNode, type TextareaHTMLAttributes } from 'react';

export type TextareaTone = 'default' | 'success' | 'danger';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
  tone?: TextareaTone;
  containerClassName?: string;
}

const TONE_CLASSES: Record<TextareaTone, string> = {
  default: 'border-line-strong focus:border-accent',
  success: 'border-success',
  danger: 'border-danger',
};

export function Textarea({
  label,
  hint,
  error,
  tone = 'default',
  required,
  rows = 4,
  className = '',
  containerClassName = '',
  id,
  ...rest
}: TextareaProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');

  return (
    <div className={`flex flex-col ${containerClassName}`}>
      <label htmlFor={fieldId} className="text-sm text-ink">
        {label}
        {required ? <span className="ml-1 text-danger">*</span> : null}
      </label>
      <textarea
        id={fieldId}
        rows={rows}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={`mt-2 w-full rounded-sm border bg-paper-raised px-3 py-2 text-base leading-relaxed text-ink placeholder:text-ink-faint transition-colors ${TONE_CLASSES[tone]} ${className}`}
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
