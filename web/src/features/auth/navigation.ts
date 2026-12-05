const AUTH_PATHS = ['/login', '/register'];

/**
 * 读取守卫跳转时保留的来源地址，只接受站内相对路径，避免开放重定向。
 */
export function readRedirectTarget(state: unknown): string {
  if (typeof state === 'object' && state !== null) {
    const from = (state as { from?: unknown }).from;
    if (
      typeof from === 'string' &&
      from.startsWith('/') &&
      !from.startsWith('//') &&
      !AUTH_PATHS.some((path) => from === path || from.startsWith(`${path}?`))
    ) {
      return from;
    }
  }
  return '/app';
}
