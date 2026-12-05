import { useEffect, useId, useState, type FormEvent } from 'react';
import { ADMIN_SEARCH_MAX_LENGTH } from '../../../api/admin';
import { Button } from '../../../design';

export interface SearchFieldProps {
  /** 当前生效的搜索词（由父组件持有，翻页时保持不变） */
  value: string;
  onSubmit: (keyword: string) => void;
  placeholder?: string;
  label: string;
}

/** 搜索：回车或点「搜索」生效，点「清除」恢复全量列表 */
export function SearchField({ value, onSubmit, placeholder, label }: SearchFieldProps) {
  const inputId = useId();
  const [draft, setDraft] = useState(value);

  // 外部（清除、路由切换）改变了生效词时同步输入框
  useEffect(() => {
    setDraft(value);
  }, [value]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(draft.trim());
  }

  const hasKeyword = draft.trim().length > 0 || value.length > 0;

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-wrap items-end gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <label htmlFor={inputId} className="text-sm text-ink">
          {label}
        </label>
        <input
          id={inputId}
          type="search"
          value={draft}
          maxLength={ADMIN_SEARCH_MAX_LENGTH}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          className="mt-2 min-h-11 w-full rounded-sm border border-line-strong bg-paper-raised px-3 text-base text-ink placeholder:text-ink-faint focus:border-accent"
        />
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" variant="secondary" size="md">
          搜索
        </Button>
        {hasKeyword ? (
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={() => {
              setDraft('');
              onSubmit('');
            }}
          >
            清除
          </Button>
        ) : null}
      </div>
    </form>
  );
}
