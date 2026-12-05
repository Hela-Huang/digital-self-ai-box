/**
 * queryKey 约定：按资源域分组，便于整域失效（如登出、清缓存）。
 * 后续阶段新增资源时沿用 `queryKeys.<domain>.<resource>(...)` 形式。
 */
export const queryKeys = {
  auth: {
    all: ['auth'] as const,
    me: () => ['auth', 'me'] as const,
  },
  persona: {
    all: ['persona'] as const,
    sessions: () => ['persona', 'sessions'] as const,
    messages: (sessionId: string) => ['persona', 'messages', sessionId] as const,
  },
  inbox: {
    all: ['inbox'] as const,
    summary: () => ['inbox', 'summary'] as const,
    list: () => ['inbox', 'list'] as const,
    question: (questionId: string) => ['inbox', 'question', questionId] as const,
  },
  public: {
    all: ['public'] as const,
    profile: (username: string) => ['public', 'profile', username] as const,
    answers: (username: string, page: number, pageSize: number) =>
      ['public', 'answers', username, page, pageSize] as const,
  },
  admin: {
    all: ['admin'] as const,
    users: (page: number, pageSize: number, q: string) =>
      ['admin', 'users', page, pageSize, q] as const,
    questions: (page: number, pageSize: number, q: string) =>
      ['admin', 'questions', page, pageSize, q] as const,
    answers: (page: number, pageSize: number, q: string) =>
      ['admin', 'answers', page, pageSize, q] as const,
    invitations: (page: number, pageSize: number) =>
      ['admin', 'invitations', page, pageSize] as const,
    logs: (page: number, pageSize: number) => ['admin', 'logs', page, pageSize] as const,
  },
} as const;
