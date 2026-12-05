import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { Button, FormAlert } from '../../design';
import { useAuth, useLogout } from '../auth/queries';
import { useInboxSummary } from '../inbox/queries';
import { personaStore } from '../persona/personaStore';

type CopyState = 'idle' | 'copied' | 'failed';

/** 复制到剪贴板：优先用 Clipboard API，失败时回退到选中 + execCommand */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限或非安全上下文导致失败，继续尝试回退方案
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function ModeLink({ to, label, badge = 0 }: { to: string; label: string; badge?: number }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `inline-flex min-h-11 items-center gap-2 border-b-2 px-1 text-sm transition-colors ${
          isActive
            ? 'border-accent text-ink'
            : 'border-transparent text-ink-muted hover:text-ink'
        }`
      }
    >
      <span>{label}</span>
      {badge > 0 ? (
        <span className="inline-flex min-w-5 items-center justify-center rounded-sm border border-accent px-1 text-xs text-accent">
          {badge > 99 ? '99+' : badge}
        </span>
      ) : null}
    </NavLink>
  );
}

/**
 * 双主界面布局：左上角统一入口切换「培养 AI 分身」与「提问箱审核」。
 * 路由出口在 `<Outlet />`，培养界面的草稿与会话状态存放在其之上的容器里，切换不丢失。
 */
export function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const logout = useLogout();
  const summary = useInboxSummary();
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const copyTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
      }
    },
    [],
  );

  const awaitingReview = summary.data?.awaiting_review ?? 0;
  const profileLink = user ? `${window.location.origin}/u/${user.username}` : '';

  function handleLogout() {
    setLogoutError(null);
    logout.mutate(undefined, {
      onSuccess: () => {
        personaStore.reset();
        navigate('/login', { replace: true });
      },
      onError: (error) => {
        setLogoutError(isApiError(error) ? error.message : '退出登录失败，请稍后重试');
      },
    });
  }

  async function handleCopy() {
    const copied = await copyText(profileLink);
    setCopyState(copied ? 'copied' : 'failed');
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
    }
    copyTimer.current = window.setTimeout(() => {
      setCopyState('idle');
      copyTimer.current = null;
    }, 2500);
  }

  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b border-line">
        <div className="mx-auto w-full max-w-3xl px-4 pt-5 pb-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs tracking-[0.24em] text-ink-faint uppercase">AI-Box · 信箱</p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-ink-muted">
                {user ? user.nickname || user.username : ''}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleLogout}
                loading={logout.isPending}
              >
                退出登录
              </Button>
            </div>
          </div>

          <nav aria-label="主界面切换" className="mt-3 flex flex-wrap items-center gap-5">
            <ModeLink to="/app/persona" label="培养 AI 分身" />
            <ModeLink to="/app/inbox" label="提问箱审核" badge={awaitingReview} />
          </nav>

          {profileLink ? (
            <div className="mt-4 flex flex-col gap-2 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs text-ink-faint">你的专属提问箱链接</p>
                <p className="truncate font-mono text-sm text-ink">{profileLink}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span aria-live="polite" className="text-xs text-ink-muted">
                  {copyState === 'copied'
                    ? '已复制'
                    : copyState === 'failed'
                      ? '复制失败，请手动复制上面的链接'
                      : ''}
                </span>
                <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
                  复制链接
                </Button>
              </div>
            </div>
          ) : null}

          {logoutError ? (
            <div className="mt-3">
              <FormAlert tone="error" title="退出登录失败">
                {logoutError}
              </FormAlert>
            </div>
          ) : null}
        </div>
      </header>

      <main
        className={`mx-auto w-full px-4 py-6 sm:px-6 sm:py-8 ${
          location.pathname.startsWith('/app/inbox') ? 'max-w-5xl' : 'max-w-3xl'
        }`}
      >
        <Outlet />
      </main>
    </div>
  );
}
