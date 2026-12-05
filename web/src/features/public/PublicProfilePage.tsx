import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { isApiError } from '../../api/client';
import { PUBLIC_ANSWERS_PAGE_SIZE, type PublicAnswer, type PublicProfile } from '../../api/public';
import { Button, Card, Divider, EmptyStatus, ErrorStatus, LoadingStatus, Page } from '../../design';
import { isNotFoundError } from './errors';
import { ProfileNotFound } from './ProfileNotFound';
import { usePublicAnswers, usePublicProfile } from './queries';

/** 阅读栏宽：信笺宽度，比表单窄栏略宽 */
const COLUMN_CLASS = 'mx-auto w-full max-w-2xl';

/** 提问入口：与 Button primary 同一套令牌，保持视觉一致 */
const ASK_LINK_CLASS =
  'inline-flex min-h-11 shrink-0 items-center justify-center rounded-sm border border-accent bg-accent px-4 text-base text-paper transition-colors hover:border-accent-strong hover:bg-accent-strong';

function toDate(value: string | null): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value: string | null): string {
  const date = toDate(value);
  return date
    ? date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
    : '';
}

function formatDateTime(value: string | null): string {
  const date = toDate(value);
  return date
    ? date.toLocaleString('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}

function displayName(profile: PublicProfile): string {
  return profile.nickname.trim() || profile.username;
}

/** 头像：缺失或加载失败时用昵称首字的文字占位，不使用图形装饰 */
function Avatar({ profile }: { profile: PublicProfile }) {
  const [failed, setFailed] = useState(false);
  const name = displayName(profile);
  const initial = Array.from(name)[0] ?? '·';

  if (profile.avatar && !failed) {
    return (
      <img
        src={profile.avatar}
        alt={`${name} 的头像`}
        onError={() => setFailed(true)}
        className="size-14 shrink-0 rounded-sm border border-line object-cover"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-14 shrink-0 items-center justify-center rounded-sm border border-line bg-paper-sunken font-serif text-lg text-ink-muted"
    >
      {initial}
    </span>
  );
}

/** 一封归档信件：问题在上，回答以细线缩进呈现，匿名问题只给标记 */
function AnswerArchiveItem({ answer }: { answer: PublicAnswer }) {
  const publishedAt = formatDateTime(answer.published_at);

  return (
    <article className="border-b border-line py-6 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs tracking-[0.2em] text-ink-faint">问</span>
        {answer.question.is_anonymous ? (
          <span className="rounded-xs border border-line px-1.5 py-0.5 text-xs text-ink-muted">
            匿名提问
          </span>
        ) : null}
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-base text-ink">
        {answer.question.content}
      </p>

      <div className="mt-4 border-l-2 border-line-strong pl-3 sm:pl-4">
        <span className="text-xs tracking-[0.2em] text-ink-faint">答</span>
        <p className="mt-1 whitespace-pre-wrap break-words text-base text-ink">{answer.content}</p>
      </div>

      {publishedAt ? <p className="mt-3 text-xs text-ink-faint">发布于 {publishedAt}</p> : null}
    </article>
  );
}

function PublicProfileContent({ username }: { username: string }) {
  const profileQuery = usePublicProfile(username);
  const [page, setPage] = useState(1);
  const answersQuery = usePublicAnswers(username, page, profileQuery.isSuccess);

  if (profileQuery.isPending) {
    return (
      <Page width="wide">
        <div className={COLUMN_CLASS}>
          <LoadingStatus label="正在载入公开主页…" />
        </div>
      </Page>
    );
  }

  if (profileQuery.isError) {
    if (isNotFoundError(profileQuery.error)) {
      return <ProfileNotFound username={username} />;
    }
    return (
      <Page width="wide">
        <div className={COLUMN_CLASS}>
          <ErrorStatus
            title="主页加载失败"
            message={isApiError(profileQuery.error) ? profileQuery.error.message : '请稍后重试。'}
            onRetry={() => void profileQuery.refetch()}
            retrying={profileQuery.isFetching}
          />
        </div>
      </Page>
    );
  }

  const profile = profileQuery.data;
  const name = displayName(profile);
  const bio = profile.bio?.trim() ?? '';
  const registeredAt = formatDate(profile.created_at);

  const answers = answersQuery.data;
  const total = answers?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PUBLIC_ANSWERS_PAGE_SIZE));

  return (
    <Page width="wide">
      <div className={COLUMN_CLASS}>
        <p className="mb-4 text-xs tracking-[0.24em] text-ink-faint uppercase">
          AI-Box · 公开提问箱
        </p>

        {/* 信笺式名片 */}
        <Card as="section" aria-labelledby="profile-heading">
          <div className="flex items-start gap-4">
            <Avatar profile={profile} />
            <div className="min-w-0">
              <h1 id="profile-heading" className="font-serif text-2xl break-words text-ink">
                {name}
              </h1>
              <p className="mt-1 text-xs break-all text-ink-faint">@{profile.username}</p>
            </div>
          </div>

          <Divider className="my-5" />

          {bio ? (
            <p className="whitespace-pre-wrap break-words text-sm text-ink-muted">{bio}</p>
          ) : (
            <p className="text-sm text-ink-faint">还没有写下简介。</p>
          )}

          {registeredAt ? (
            <p className="mt-4 text-xs text-ink-faint">注册于 {registeredAt}</p>
          ) : null}

          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-ink-muted">有问题想问 {name}？写下来放进 TA 的提问箱。</p>
            <Link
              to={`/u/${encodeURIComponent(profile.username)}/ask`}
              className={ASK_LINK_CLASS}
            >
              提问
            </Link>
          </div>
        </Card>

        {/* 归档信件：公开回答 */}
        <section aria-labelledby="public-answers-heading" className="mt-10">
          <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-3">
            <h2 id="public-answers-heading" className="font-serif text-xl text-ink">
              公开的回答
            </h2>
            {answers ? <p className="text-xs text-ink-faint">共 {total} 条</p> : null}
          </header>

          <div className="mt-2">
            {answersQuery.isError ? (
              <div className="mt-4">
                <ErrorStatus
                  title="回答列表加载失败"
                  message={
                    isApiError(answersQuery.error) ? answersQuery.error.message : '请稍后重试。'
                  }
                  onRetry={() => void answersQuery.refetch()}
                  retrying={answersQuery.isFetching}
                />
              </div>
            ) : !answers ? (
              <div className="mt-4">
                <LoadingStatus label="正在载入公开回答…" />
              </div>
            ) : answers.answers.length === 0 ? (
              <div className="mt-4">
                <EmptyStatus
                  title={total === 0 ? '还没有公开的回答' : '这一页没有回答'}
                  message={
                    total === 0
                      ? '回答需要经过本人确认后才会出现在这里。'
                      : '可以翻回上一页继续浏览。'
                  }
                />
              </div>
            ) : (
              answers.answers.map((answer) => (
                <AnswerArchiveItem key={answer.id} answer={answer} />
              ))
            )}
          </div>

          {totalPages > 1 ? (
            <nav
              aria-label="公开回答分页"
              className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-4"
            >
              <p aria-live="polite" className="text-sm text-ink-muted">
                第 {page} / {totalPages} 页{answersQuery.isFetching ? ' · 正在载入…' : ''}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1 || answersQuery.isFetching}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  上一页
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= totalPages || answersQuery.isFetching}
                  onClick={() => setPage((current) => current + 1)}
                >
                  下一页
                </Button>
              </div>
            </nav>
          ) : null}
        </section>
      </div>
    </Page>
  );
}

/** 公开主页 `/u/:username`：无需登录即可完整浏览 */
export function PublicProfilePage() {
  const params = useParams();
  const username = params.username ?? '';
  // 用户名变化时重置分页等本地状态
  return <PublicProfileContent key={username} username={username} />;
}
