import { useMutation, useQueryClient } from '@tanstack/react-query';
import { login, logout, type LoginPayload, type User } from '../../api/auth';
import { queryKeys } from '../../api/queryKeys';
import { sessionStore, clearSessionMarker, markSessionEstablished } from '../auth/session';

export type AdminLoginResult = { ok: true; user: User } | { ok: false; user: User };

/**
 * 管理端登录：复用 `POST /api/auth/login`。
 * 登录成功但 `role !== 'admin'` 时立即登出，不建立管理端会话，由界面提示「该账号不是管理员」。
 */
export function useAdminLogin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: LoginPayload): Promise<AdminLoginResult> => {
      const user = await login(payload);
      if (user.role !== 'admin') {
        // 立即撤销这次登录产生的 Cookie；登出失败也按未建立会话处理
        try {
          await logout();
        } catch {
          // 忽略：下方统一清空本地登录态
        }
        return { ok: false, user };
      }
      return { ok: true, user };
    },
    onSuccess: (result) => {
      if (result.ok) {
        sessionStore.setInvalidated(false);
        sessionStore.setExpired(false);
        markSessionEstablished();
        queryClient.setQueryData(queryKeys.auth.me(), result.user);
        return;
      }
      // 非管理员：清空全部缓存并标记未登录，避免残留上一个账号的数据
      queryClient.clear();
      clearSessionMarker();
      sessionStore.setInvalidated(true);
      sessionStore.setExpired(false);
    },
  });
}
