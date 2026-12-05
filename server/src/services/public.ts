import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { answers, questions } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { findUserByUsername } from './users.js';

/** 公开主页展示信息：仅公开字段，不含内部 ID、角色与状态 */
export interface PublicProfile {
  username: string;
  nickname: string;
  avatar: string | null;
  bio: string | null;
  created_at: string;
}

export interface PublicAnswerItem {
  id: string;
  question: { content: string; is_anonymous: boolean };
  content: string;
  published_at: string | null;
}

export interface PublicAnswerPage {
  answers: PublicAnswerItem[];
  page: number;
  page_size: number;
  total: number;
}

function requireUser(db: Database, username: string) {
  const user = findUserByUsername(db, username);
  if (!user) {
    throw new AppError('NOT_FOUND', '用户不存在');
  }
  return user;
}

export function getPublicProfile(db: Database, username: string): PublicProfile {
  const user = requireUser(db, username);
  return {
    username: user.username,
    nickname: user.nickname,
    avatar: user.avatar ?? null,
    bio: user.bio ?? null,
    created_at: user.createdAt.toISOString(),
  };
}

/**
 * 公开回答列表：只返回 answers.status = 'published'、对应问题未删除、
 * 且 final_content 非空的回答，按发布时间倒序分页。
 * 查询与映射都不读取任何提问者身份字段。
 */
export function listPublicAnswers(
  db: Database,
  username: string,
  page: number,
  pageSize: number,
): PublicAnswerPage {
  const user = requireUser(db, username);

  const where = and(
    eq(answers.ownerUserId, user.id),
    eq(answers.status, 'published'),
    ne(questions.status, 'deleted'),
    sql`trim(${answers.finalContent}) <> ''`,
  );

  const totalRow = db
    .select({ total: sql<number>`count(*)` })
    .from(answers)
    .innerJoin(questions, eq(answers.questionId, questions.id))
    .where(where)
    .get();

  const rows = db
    .select({
      id: answers.id,
      finalContent: answers.finalContent,
      publishedAt: answers.publishedAt,
      questionContent: questions.content,
      isAnonymous: questions.isAnonymous,
    })
    .from(answers)
    .innerJoin(questions, eq(answers.questionId, questions.id))
    .where(where)
    .orderBy(desc(answers.publishedAt), desc(sql`answers.rowid`))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all();

  return {
    answers: rows.map((row) => ({
      id: row.id,
      question: { content: row.questionContent, is_anonymous: row.isAnonymous },
      content: row.finalContent as string,
      published_at: row.publishedAt ? row.publishedAt.toISOString() : null,
    })),
    page,
    page_size: pageSize,
    total: totalRow?.total ?? 0,
  };
}
