/**
 * 管理端数据层：五个列表查询 + 写操作。
 * 写操作成功后统一失效管理端全部缓存，并失效受影响的公开主页与收件箱缓存，
 * 保证界面与公开主页看到的是同一份最新状态。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  ADMIN_PAGE_SIZE,
  createAdminInvitations,
  deleteAdminAnswer,
  deleteAdminQuestion,
  fetchAdminAnswers,
  fetchAdminInvitations,
  fetchAdminLogs,
  fetchAdminQuestions,
  fetchAdminUsers,
  updateAdminInvitationStatus,
  updateAdminUserStatus,
  type AdminUserStatus,
  type CreateAdminInvitationsInput,
} from '../../api/admin';
import { queryKeys } from '../../api/queryKeys';

export function useAdminUsers(page: number, q: string) {
  return useQuery({
    queryKey: queryKeys.admin.users(page, ADMIN_PAGE_SIZE, q),
    queryFn: () => fetchAdminUsers({ page, pageSize: ADMIN_PAGE_SIZE, q }),
    placeholderData: keepPreviousData,
  });
}

export function useAdminQuestions(page: number, q: string) {
  return useQuery({
    queryKey: queryKeys.admin.questions(page, ADMIN_PAGE_SIZE, q),
    queryFn: () => fetchAdminQuestions({ page, pageSize: ADMIN_PAGE_SIZE, q }),
    placeholderData: keepPreviousData,
  });
}

export function useAdminAnswers(page: number, q: string) {
  return useQuery({
    queryKey: queryKeys.admin.answers(page, ADMIN_PAGE_SIZE, q),
    queryFn: () => fetchAdminAnswers({ page, pageSize: ADMIN_PAGE_SIZE, q }),
    placeholderData: keepPreviousData,
  });
}

export function useAdminInvitations(page: number) {
  return useQuery({
    queryKey: queryKeys.admin.invitations(page, ADMIN_PAGE_SIZE),
    queryFn: () => fetchAdminInvitations({ page, pageSize: ADMIN_PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
}

export function useAdminLogs(page: number) {
  return useQuery({
    queryKey: queryKeys.admin.logs(page, ADMIN_PAGE_SIZE),
    queryFn: () => fetchAdminLogs({ page, pageSize: ADMIN_PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
}

/** 管理端写操作成功后刷新：管理端列表 + 受影响内容的公开主页与收件箱 */
function useAdminRefresh() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.public.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all }),
    ]);
  }, [queryClient]);
}

export function useUpdateUserStatus() {
  const refresh = useAdminRefresh();
  return useMutation({
    mutationFn: (input: { userId: string; status: AdminUserStatus }) =>
      updateAdminUserStatus(input.userId, input.status),
    onSuccess: refresh,
  });
}

export function useDeleteQuestion() {
  const refresh = useAdminRefresh();
  return useMutation({
    mutationFn: (questionId: string) => deleteAdminQuestion(questionId),
    onSuccess: refresh,
  });
}

export function useDeleteAnswer() {
  const refresh = useAdminRefresh();
  return useMutation({
    mutationFn: (answerId: string) => deleteAdminAnswer(answerId),
    onSuccess: refresh,
  });
}

export function useCreateInvitations() {
  const refresh = useAdminRefresh();
  return useMutation({
    mutationFn: (input: CreateAdminInvitationsInput) => createAdminInvitations(input),
    onSuccess: refresh,
  });
}

export function useUpdateInvitationStatus() {
  const refresh = useAdminRefresh();
  return useMutation({
    mutationFn: (input: { invitationId: string; status: 'available' | 'disabled' }) =>
      updateAdminInvitationStatus(input.invitationId, input.status),
    onSuccess: refresh,
  });
}
