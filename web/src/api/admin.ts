/**
 * 运营管理后台接口（/api/admin/*）。
 * 鉴权由后端强制执行：未登录 401 AUTH_REQUIRED，非管理员 403 FORBIDDEN。
 * 列表接口统一 page（默认 1）/ page_size（默认 20，范围 1-100）与可选搜索词 q。
 */
import { apiRequest } from './client';
import type { AnswerStatus } from './inbox';
import type { QuestionStatus } from './questions';

/** 与后端 `ADMIN_PAGE_SIZE_DEFAULT` 一致 */
export const ADMIN_PAGE_SIZE = 20;
/** 与后端 `ADMIN_PAGE_SIZE_MAX` 一致 */
export const ADMIN_PAGE_SIZE_MAX = 100;
/** 与后端 `ADMIN_SEARCH_MAX_LENGTH` 一致 */
export const ADMIN_SEARCH_MAX_LENGTH = 100;
/** 与后端 `ADMIN_INVITATION_COUNT_MAX` 一致 */
export const ADMIN_INVITATION_COUNT_MAX = 100;

export type AdminUserRole = 'user' | 'admin';
export type AdminUserStatus = 'active' | 'restricted';
export type AdminInvitationStatus = 'available' | 'used' | 'disabled';

/** 列表里的用户摘要（箱主 / 提问者 / 使用者 / 创建者 / 操作人） */
export interface AdminUserBrief {
  id: string;
  username: string;
  nickname: string;
}

export interface AdminUserItem extends AdminUserBrief {
  role: AdminUserRole;
  status: AdminUserStatus;
  created_at: string;
  question_count: number;
  answer_count: number;
}

export interface AdminQuestionItem {
  id: string;
  content: string;
  is_anonymous: boolean;
  status: QuestionStatus;
  owner: AdminUserBrief;
  /** 匿名问题恒为 null，与箱主端、公开接口保持一致的隐私口径 */
  asker: AdminUserBrief | null;
  created_at: string;
}

export interface AdminAnswerItem {
  id: string;
  question_id: string;
  question_content: string;
  owner: AdminUserBrief;
  status: AnswerStatus;
  ai_content: string | null;
  final_content: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminInvitationItem {
  id: string;
  status: AdminInvitationStatus;
  expires_at: string | null;
  used_by: AdminUserBrief | null;
  used_at: string | null;
  created_by: AdminUserBrief | null;
  created_at: string;
}

export interface AdminLogItem {
  id: string;
  operator: AdminUserBrief | null;
  action: string;
  target_type: string;
  target_id: string | null;
  /** JSON 字符串，例如 `{"previous_status":"active"}` */
  detail: string | null;
  created_at: string;
}

export interface AdminCreatedInvitation {
  id: string;
  /** 明文邀请码，仅在创建响应中出现一次 */
  code: string;
  expires_at: string | null;
}

/** 五个列表接口共有的分页字段 */
interface AdminPageFields {
  page: number;
  page_size: number;
  total: number;
}

export interface AdminUsersPage extends AdminPageFields {
  users: AdminUserItem[];
}

export interface AdminQuestionsPage extends AdminPageFields {
  questions: AdminQuestionItem[];
}

export interface AdminAnswersPage extends AdminPageFields {
  answers: AdminAnswerItem[];
}

export interface AdminInvitationsPage extends AdminPageFields {
  invitations: AdminInvitationItem[];
}

export interface AdminLogsPage extends AdminPageFields {
  logs: AdminLogItem[];
}

export interface AdminListQuery {
  page: number;
  pageSize?: number;
  q?: string;
}

export interface AdminPageQuery {
  page: number;
  pageSize?: number;
}

function buildQuery(input: { page: number; pageSize?: number; q?: string }): string {
  const params = new URLSearchParams();
  params.set('page', String(input.page));
  params.set('page_size', String(input.pageSize ?? ADMIN_PAGE_SIZE));
  const keyword = (input.q ?? '').trim();
  if (keyword.length > 0) {
    params.set('q', keyword);
  }
  return `?${params.toString()}`;
}

/* ───────────────────────── 用户 ───────────────────────── */

export async function fetchAdminUsers(query: AdminListQuery): Promise<AdminUsersPage> {
  return apiRequest<AdminUsersPage>(`/admin/users${buildQuery(query)}`);
}

/** 限制 / 恢复账号；管理员不能修改自己的状态（后端返回 400） */
export async function updateAdminUserStatus(
  userId: string,
  status: AdminUserStatus,
): Promise<AdminUserItem> {
  const { user } = await apiRequest<{ user: AdminUserItem }>(
    `/admin/users/${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: { status } },
  );
  return user;
}

/* ───────────────────────── 问题 ───────────────────────── */

export async function fetchAdminQuestions(query: AdminListQuery): Promise<AdminQuestionsPage> {
  return apiRequest<AdminQuestionsPage>(`/admin/questions${buildQuery(query)}`);
}

/** 软删除：公开主页与箱主收件箱都不再展示 */
export async function deleteAdminQuestion(questionId: string): Promise<AdminQuestionItem> {
  const { question } = await apiRequest<{ question: AdminQuestionItem }>(
    `/admin/questions/${encodeURIComponent(questionId)}`,
    { method: 'DELETE' },
  );
  return question;
}

/* ───────────────────────── 回答 ───────────────────────── */

export async function fetchAdminAnswers(query: AdminListQuery): Promise<AdminAnswersPage> {
  return apiRequest<AdminAnswersPage>(`/admin/answers${buildQuery(query)}`);
}

/** 软删除：公开主页不再展示，箱主也无法再审核 */
export async function deleteAdminAnswer(answerId: string): Promise<AdminAnswerItem> {
  const { answer } = await apiRequest<{ answer: AdminAnswerItem }>(
    `/admin/answers/${encodeURIComponent(answerId)}`,
    { method: 'DELETE' },
  );
  return answer;
}

/* ───────────────────────── 邀请码 ───────────────────────── */

export async function fetchAdminInvitations(query: AdminPageQuery): Promise<AdminInvitationsPage> {
  return apiRequest<AdminInvitationsPage>(`/admin/invitations${buildQuery(query)}`);
}

export interface CreateAdminInvitationsInput {
  count: number;
  /** ISO 日期字符串；留空表示长期有效 */
  expiresAt?: string | null;
}

/** 批量创建：明文邀请码只在本次响应里返回一次 */
export async function createAdminInvitations(
  input: CreateAdminInvitationsInput,
): Promise<AdminCreatedInvitation[]> {
  const body: { count: number; expires_at?: string } = { count: input.count };
  if (input.expiresAt) {
    body.expires_at = input.expiresAt;
  }
  const { invitations } = await apiRequest<{ invitations: AdminCreatedInvitation[] }>(
    '/admin/invitations',
    { method: 'POST', body },
  );
  return invitations;
}

/** 停用 / 恢复未使用的邀请码；已使用的返回 409 CONFLICT */
export async function updateAdminInvitationStatus(
  invitationId: string,
  status: 'available' | 'disabled',
): Promise<AdminInvitationItem> {
  const { invitation } = await apiRequest<{ invitation: AdminInvitationItem }>(
    `/admin/invitations/${encodeURIComponent(invitationId)}`,
    { method: 'PATCH', body: { status } },
  );
  return invitation;
}

/* ───────────────────────── 操作日志 ───────────────────────── */

export async function fetchAdminLogs(query: AdminPageQuery): Promise<AdminLogsPage> {
  return apiRequest<AdminLogsPage>(`/admin/logs${buildQuery(query)}`);
}
