import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchMe,
  login,
  logout,
  register,
  type LoginPayload,
  type RegisterPayload,
  type User,
} from '../../api/auth';
import { ApiError, isApiError } from '../../api/client';
import { queryKeys } from '../../api/queryKeys';
import {
  clearSessionMarker,
  markSessionEstablished,
  sessionStore,
  useSessionInvalidated,
} from './session';

/** GET /api/users/me；登录态失效后不再发起请求 */
export function useMe() {
  const invalidated = useSessionInvalidated();
  return useQuery({
    queryKey: queryKeys.auth.me(),
    queryFn: async () => {
      const user = await fetchMe();
      // 服务端确认了有效会话：此后若再收到 401，才算「登录已失效」
      markSessionEstablished();
      return user;
    },
    enabled: !invalidated,
    retry: false,
    // 失败后不因新观察者挂载而自动重试：否则登录页挂载 → 重新请求 → 回到加载态 → 卸载，形成循环。
    // 需要重试时由界面的「重试」按钮显式触发。
    retryOnMount: false,
    staleTime: 5 * 60 * 1000,
  });
}

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'error';

export interface AuthState {
  status: AuthStatus;
  user: User | null;
  /** 仅 status === 'error' 时存在；AUTH_REQUIRED 归入 anonymous，不算错误 */
  error: ApiError | null;
  refetch: () => void;
  isFetching: boolean;
}

/** 路由守卫与页面共用的登录态视图 */
export function useAuth(): AuthState {
  const invalidated = useSessionInvalidated();
  const query = useMe();
  const { isFetching } = query;

  const refetch = () => {
    void query.refetch();
  };

  if (invalidated) {
    return { status: 'anonymous', user: null, error: null, refetch, isFetching };
  }
  if (query.data) {
    return { status: 'authenticated', user: query.data, error: null, refetch, isFetching };
  }
  if (query.isPending) {
    return { status: 'loading', user: null, error: null, refetch, isFetching };
  }
  if (query.error) {
    if (isApiError(query.error) && query.error.code === 'AUTH_REQUIRED') {
      return { status: 'anonymous', user: null, error: null, refetch, isFetching };
    }
    const error = isApiError(query.error)
      ? query.error
      : new ApiError({
          code: 'INTERNAL',
          message: '加载登录态失败，请稍后重试',
          requestId: null,
          details: null,
          status: 0,
        });
    return { status: 'error', user: null, error, refetch, isFetching };
  }
  return { status: 'anonymous', user: null, error: null, refetch, isFetching };
}

function useAuthSuccess() {
  const queryClient = useQueryClient();
  return (user: User) => {
    sessionStore.setInvalidated(false);
    sessionStore.setExpired(false);
    markSessionEstablished();
    queryClient.setQueryData(queryKeys.auth.me(), user);
  };
}

export function useLogin() {
  const onSuccess = useAuthSuccess();
  return useMutation({
    mutationFn: (payload: LoginPayload) => login(payload),
    onSuccess,
  });
}

export function useRegister() {
  const onSuccess = useAuthSuccess();
  return useMutation({
    mutationFn: (payload: RegisterPayload) => register(payload),
    onSuccess,
  });
}

/** 登出成功后清空全部缓存，避免上一个账号的数据残留 */
export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: logout,
    onSuccess: () => {
      queryClient.clear();
      clearSessionMarker();
      sessionStore.setInvalidated(true);
      sessionStore.setExpired(false);
    },
  });
}
