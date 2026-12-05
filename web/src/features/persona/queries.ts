import { useQuery } from '@tanstack/react-query';
import { listMessages, listSessions } from '../../api/persona';
import { queryKeys } from '../../api/queryKeys';

/** 会话列表：进入培养界面时据此选定最近一条会话 */
export function usePersonaSessions() {
  return useQuery({
    queryKey: queryKeys.persona.sessions(),
    queryFn: listSessions,
  });
}

/** 消息历史；流式增量通过 queryClient 直接写入同一缓存 */
export function usePersonaMessages(sessionId: string | null) {
  return useQuery({
    queryKey: queryKeys.persona.messages(sessionId ?? ''),
    queryFn: () => {
      if (sessionId === null) {
        throw new Error('缺少会话 ID');
      }
      return listMessages(sessionId);
    },
    enabled: sessionId !== null,
  });
}
