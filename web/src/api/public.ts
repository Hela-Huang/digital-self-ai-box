/**
 * 公开接口：无需登录，只读已发布内容。
 * 返回体不含任何提问者身份字段，前端也不得推测或补全。
 */
import { apiRequest } from './client';

export interface PublicProfile {
  username: string;
  nickname: string;
  avatar: string | null;
  bio: string | null;
  created_at: string;
}

export interface PublicAnswer {
  id: string;
  question: { content: string; is_anonymous: boolean };
  content: string;
  published_at: string | null;
}

export interface PublicAnswerPage {
  answers: PublicAnswer[];
  page: number;
  page_size: number;
  total: number;
}

/** 与后端 `publicAnswersQuerySchema` 的默认值一致 */
export const PUBLIC_ANSWERS_PAGE_SIZE = 10;

export async function fetchPublicProfile(username: string): Promise<PublicProfile> {
  const { profile } = await apiRequest<{ profile: PublicProfile }>(
    `/public/users/${encodeURIComponent(username)}`,
  );
  return profile;
}

export async function fetchPublicAnswers(
  username: string,
  page: number,
  pageSize: number = PUBLIC_ANSWERS_PAGE_SIZE,
): Promise<PublicAnswerPage> {
  return apiRequest<PublicAnswerPage>(
    `/public/users/${encodeURIComponent(username)}/answers?page=${page}&page_size=${pageSize}`,
  );
}
