import { Navigate, Outlet, useLocation } from 'react-router';
import { ErrorStatus, LoadingStatus, Page } from '../../design';
import { useAuth } from '../auth/queries';

function AdminPendingScreen() {
  return (
    <Page>
      <LoadingStatus label="正在确认管理员身份…" />
    </Page>
  );
}

/**
 * 管理端路由守卫：
 * - 未登录 → 跳 `/admin/login`，保留来源地址
 * - 已登录但不是管理员 → 跳 `/admin/login` 并带上「无权限」原因，由登录页明确提示
 */
export function RequireAdmin() {
  const auth = useAuth();
  const location = useLocation();
  const from = `${location.pathname}${location.search}`;

  if (auth.status === 'loading') {
    return <AdminPendingScreen />;
  }

  if (auth.status === 'error') {
    return (
      <Page>
        <ErrorStatus
          title="无法确认登录状态"
          message={auth.error?.message}
          onRetry={auth.refetch}
          retrying={auth.isFetching}
        />
      </Page>
    );
  }

  if (auth.status === 'anonymous') {
    return <Navigate to="/admin/login" replace state={{ from, reason: 'unauthenticated' }} />;
  }

  if (auth.user?.role !== 'admin') {
    return <Navigate to="/admin/login" replace state={{ from, reason: 'forbidden' }} />;
  }

  return <Outlet />;
}

/** 管理端登录页：已登录管理员直接进入后台，其余情况渲染登录表单 */
export function AdminGuestOnly() {
  const auth = useAuth();

  if (auth.status === 'loading') {
    return <AdminPendingScreen />;
  }

  if (auth.status === 'authenticated' && auth.user?.role === 'admin') {
    return <Navigate to="/admin/users" replace />;
  }

  return <Outlet />;
}
