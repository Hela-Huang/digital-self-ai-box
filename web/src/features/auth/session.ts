import { useSyncExternalStore } from 'react';

/**
 * 登录态「已失效」标记。
 * 401（AUTH_REQUIRED）或登出成功后置为 true，此时不再请求 /api/users/me，
 * 避免未登录状态下反复触发 401 → 清缓存 → 重试的循环；登录/注册成功后复位。
 *
 * `expired` 区分「被动失效（401）」与「主动登出」：前者需要在登录页明确提示登录已失效。
 * 放在 store 而非路由 state，避免守卫的二次跳转覆盖提示。
 * 只有确认持有过有效会话（见下方「曾持有会话」标记）时 401 才置 `expired`，
 * 从未登录过的访客遇到 401 一律按「未登录」处理，避免误报。
 */

const SESSION_MARKER_KEY = 'ai_box_had_session';

/** 是否曾经持有过有效会话：只有这种情况下的 401 才算「登录已失效」 */
export function hasSessionMarker(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_MARKER_KEY) === '1';
  } catch {
    // sessionStorage 不可用（隐私模式等）时按「从未登录」处理，宁可不提示也不误报
    return false;
  }
}

/** 确认持有有效会话后调用（登录/注册成功、`/api/users/me` 成功） */
export function markSessionEstablished(): void {
  try {
    window.sessionStorage.setItem(SESSION_MARKER_KEY, '1');
  } catch {
    // 忽略：标记缺失只会让后续 401 按「未登录」处理
  }
}

/** 主动登出后调用：之后的 401 不再提示「登录已失效」 */
export function clearSessionMarker(): void {
  try {
    window.sessionStorage.removeItem(SESSION_MARKER_KEY);
  } catch {
    // 忽略
  }
}

let invalidated = false;
let expired = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export const sessionStore = {
  isInvalidated: (): boolean => invalidated,
  isExpired: (): boolean => expired,
  setInvalidated(next: boolean): void {
    if (invalidated === next) {
      return;
    }
    invalidated = next;
    emit();
  },
  setExpired(next: boolean): void {
    if (expired === next) {
      return;
    }
    expired = next;
    emit();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useSessionInvalidated(): boolean {
  return useSyncExternalStore(
    sessionStore.subscribe,
    sessionStore.isInvalidated,
    sessionStore.isInvalidated,
  );
}

export function useSessionExpired(): boolean {
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.isExpired, sessionStore.isExpired);
}
