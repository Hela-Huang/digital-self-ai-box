import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  fetchPublicAnswers,
  fetchPublicProfile,
  PUBLIC_ANSWERS_PAGE_SIZE,
} from '../../api/public';
import { queryKeys } from '../../api/queryKeys';
import { createQuestion, type CreateQuestionInput } from '../../api/questions';

/** 公开主页展示信息；用户不存在时后端返回 404 NOT_FOUND */
export function usePublicProfile(username: string) {
  return useQuery({
    queryKey: queryKeys.public.profile(username),
    queryFn: () => fetchPublicProfile(username),
  });
}

/** 公开回答列表；翻页时保留上一页内容，避免列表闪烁。主页不存在时不必请求 */
export function usePublicAnswers(username: string, page: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.public.answers(username, page, PUBLIC_ANSWERS_PAGE_SIZE),
    queryFn: () => fetchPublicAnswers(username, page, PUBLIC_ANSWERS_PAGE_SIZE),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** 提交问题；失败后沿用同一份草稿的幂等键由页面负责 */
export function useCreateQuestion() {
  return useMutation({
    mutationFn: (input: CreateQuestionInput) => createQuestion(input),
  });
}
