import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { isApiError } from '../../api/client';
import { Button, FormAlert } from '../../design';
import { useAuth, useLogout } from '../auth/queries';

const NAV_ITEMS = [
  { to: '/admin/users', label: '用户' },
  { to: '/admin/questions', label: '问题' },
  { to: '/admin/answers', label: '回答' },
  { to: '/admin/invitations', label: '邀请码' },
  { to: '/admin/logs', label: '操作日志' },
] as const;

function AdminNavLink({ to, label }: { to: string; label: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `inline-flex min-h-11 items-center border-b-2 px-1 text-sm transition-colors ${
          isActive ? 'border-accent text-ink' : 'border-transparent text-ink-muted hover:text-ink'
        }`
      }
    >
      {label}
    </NavLink>
  );
}

/** 运营后台布局：顶部导航五项 + 退出登录；窄屏下导航换行，不横向溢出 */
export function AdminLayout() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const logout = useLogout();
  const [logoutError, setLogoutError] = useState<string | null>(null);

  function handleLogout() {
    setLogoutError(null);
    logout.mutate(undefined, {
      onSuccess: () => {
        navigate('/admin/login', { replace: true });
      },
      onError: (error) => {
        setLogoutError(isApiError(error) ? error.message : '退出登录失败，请稍后重试');
      },
    });
  }

  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b border-line">
        <div className="mx-auto w-full max-w-6xl px-4 pt-5 pb-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs tracking-[0.24em] text-ink-faint uppercase">AI-Box · 运营后台</p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-ink-muted">
                {user ? user.nickname || user.username : ''}
              </span>
              <Button variant="ghost" size="sm" onClick={handleLogout} loading={logout.isPending}>
                退出登录
              </Button>
            </div>
          </div>

          <nav aria-label="运营后台导航" className="mt-3 flex flex-wrap items-center gap-5">
            {NAV_ITEMS.map((item) => (
              <AdminNavLink key={item.to} to={item.to} label={item.label} />
            ))}
          </nav>

          {logoutError ? (
            <div className="mt-3">
              <FormAlert tone="error" title="退出登录失败">
                {logoutError}
              </FormAlert>
            </div>
          ) : null}
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}
