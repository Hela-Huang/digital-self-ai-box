/**
 * 管理端守卫跳转时保留的来源地址，只接受 `/admin/*` 站内相对路径，避免开放重定向。
 */
export function readAdminRedirectTarget(state: unknown): string {
  if (typeof state === 'object' && state !== null) {
    const from = (state as { from?: unknown }).from;
    if (
      typeof from === 'string' &&
      from.startsWith('/admin') &&
      !from.startsWith('/admin/login') &&
      !from.startsWith('//')
    ) {
      return from;
    }
  }
  return '/admin/users';
}
