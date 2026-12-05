import { Link } from 'react-router';
import { Card, Page } from '../../design';

/** 用户不存在时的 404 状态：给出可读说明与回首页入口，不暴露任何错误堆栈 */
export function ProfileNotFound({ username }: { username: string }) {
  return (
    <Page>
      <Card>
        <p className="text-xs tracking-[0.24em] text-ink-faint uppercase">404</p>
        <h1 className="mt-3 font-serif text-2xl text-ink">找不到这个提问箱</h1>
        <p className="mt-2 text-sm text-ink-muted">
          用户名「{username}」对应的公开主页不存在，请确认链接是否完整。
        </p>
        <p className="mt-5">
          <Link
            to="/"
            className="text-sm text-accent underline underline-offset-4 hover:text-accent-strong"
          >
            回到 AI-Box 首页
          </Link>
        </p>
      </Card>
    </Page>
  );
}
