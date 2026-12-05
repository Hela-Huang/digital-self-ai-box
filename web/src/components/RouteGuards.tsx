import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Navigate, Outlet, isRouteErrorResponse, useLocation, useNavigate, useRouteError } from 'react-router';
import { setUnauthorizedHandler } from '../api/client';
import { ErrorStatus, LoadingStatus, Page, PageHeader } from '../design';
import { useAuth } from '../features/auth/queries';
import { readRedirectTarget } from '../features/auth/navigation';
import { hasSessionMarker, sessionStore } from '../features/auth/session';

const AUTH_PATHS = ['/login', '/register', '/admin/login'];

function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.includes(pathname);
}

/** 管理端页面的登录态失效回到管理端入口，用户端回到用户端入口 */
function loginPathFor(pathname: string): string {
  return pathname.startsWith('/admin') ? '/admin/login' : '/login';
}

/**
 * 注册 401（AUTH_REQUIRED）统一处理：清空全部缓存、标记登录态失效并跳转到对应入口
 * （用户端 `/login`、管理端 `/admin/login`），同时保留来源地址，登录成功后可回到原页面。
 *
 * 「登录已失效」提示只在曾经持有过有效会话时给出；从未登录过的访客收到 401 属于正常未登录，
 * 只标记失效（避免重复请求）而不提示失效。
 */
export function AuthSessionBridge() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const locationRef = useRef(location);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      queryClient.clear();
      sessionStore.setInvalidated(true);
      sessionStore.setExpired(hasSessionMarker());
      const current = locationRef.current;
      if (!isAuthPath(current.pathname)) {
        navigate(loginPathFor(current.pathname), {
          replace: true,
          state: { from: `${current.pathname}${current.search}` },
        });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, queryClient]);

  return null;
}

function AuthPendingScreen() {
  return (
    <Page>
      <LoadingStatus label="正在确认登录状态…" />
    </Page>
  );
}

/** 受保护路由：未登录跳转 `/login` 并保留来源地址 */
export function RequireAuth() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'loading') {
    return <AuthPendingScreen />;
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
    return (
      <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
    );
  }

  return <Outlet />;
}

/** 游客路由：已登录时回到守卫保留的来源地址（缺省 `/app`）；登录态查询失败时仍渲染表单，避免白屏 */
export function GuestOnly() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'loading') {
    return <AuthPendingScreen />;
  }

  if (auth.status === 'authenticated') {
    // 登录态一旦成立本组件即卸载，登录页自己的 navigate 可能来不及执行，
    // 因此这里直接跳到来源地址，避免回跳被 /app 覆盖。
    return <Navigate to={readRedirectTarget(location.state)} replace />;
  }

  return <Outlet />;
}

/** 默认重定向：已登录去 `/app`，否则去 `/login` */
export function RootRedirect() {
  const auth = useAuth();

  if (auth.status === 'loading') {
    return <AuthPendingScreen />;
  }

  return <Navigate to={auth.status === 'authenticated' ? '/app' : '/login'} replace />;
}

/** 路由级错误兜底 */
export function RouteErrorScreen() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : '未知错误';

  return (
    <Page>
      <PageHeader eyebrow="AI-Box" title="页面出错了" />
      <div className="mt-6">
        <ErrorStatus
          title="无法渲染该页面"
          message={message}
          onRetry={() => window.location.reload()}
          retryLabel="刷新页面"
        />
      </div>
    </Page>
  );
}
