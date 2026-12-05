import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { getFieldErrors } from '../../api/client';
import { Button, Card, Form, FormActions, FormAlert, Input, Page, PageHeader } from '../../design';
import { describeAuthError, type AuthAlert } from '../auth/errors';
import { useAuth } from '../auth/queries';
import { useSessionExpired } from '../auth/session';
import { useAdminLogin } from './adminSession';
import { readAdminRedirectTarget } from './navigation';

interface LoginFieldErrors {
  username?: string;
  password?: string;
}

type GuardReason = 'unauthenticated' | 'forbidden';

function readGuardReason(state: unknown): GuardReason | null {
  if (typeof state === 'object' && state !== null) {
    const reason = (state as { reason?: unknown }).reason;
    if (reason === 'unauthenticated' || reason === 'forbidden') {
      return reason;
    }
  }
  return null;
}

/** 独立管理端入口 `/admin/login`：仅管理员账号可进入运营后台 */
export function AdminLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const login = useAdminLogin();
  const expired = useSessionExpired();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [alert, setAlert] = useState<AuthAlert | null>(null);

  const target = readAdminRedirectTarget(location.state);
  const reason = readGuardReason(location.state);
  // 已登录但不是管理员：守卫跳转过来，或用户端会话仍在
  const currentUser = auth.status === 'authenticated' ? auth.user : null;
  const notAdmin = currentUser !== null && currentUser.role !== 'admin';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAlert(null);

    const trimmedUsername = username.trim();
    const nextFieldErrors: LoginFieldErrors = {
      username: trimmedUsername.length === 0 ? '请输入账号' : undefined,
      password: password.length === 0 ? '请输入密码' : undefined,
    };
    setFieldErrors(nextFieldErrors);
    if (nextFieldErrors.username || nextFieldErrors.password) {
      return;
    }

    login.mutate(
      { username: trimmedUsername, password },
      {
        onSuccess: (result) => {
          if (result.ok) {
            navigate(target, { replace: true });
            return;
          }
          setAlert({
            tone: 'error',
            title: '该账号不是管理员',
            message: `账号 ${result.user.username} 没有运营后台权限，已退出本次登录。请使用管理员账号登录。`,
          });
          setPassword('');
        },
        onError: (error) => {
          const fields = getFieldErrors(error);
          const nextErrors: LoginFieldErrors = {
            username: fields.username,
            password: fields.password,
          };
          setFieldErrors(nextErrors);
          const hasFieldError = Boolean(nextErrors.username || nextErrors.password);
          setAlert(hasFieldError ? null : describeAuthError(error, '登录失败'));
        },
      },
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="AI-Box · 运营后台"
        title="管理端登录"
        description="仅管理员账号可进入运营后台。"
      />

      {reason === 'forbidden' || notAdmin ? (
        <div className="mt-6">
          <FormAlert tone="warning" title="无权限访问运营后台">
            {currentUser
              ? `当前账号 ${currentUser.username} 不是管理员，请使用管理员账号登录。`
              : '该账号不是管理员，请使用管理员账号登录。'}
          </FormAlert>
        </div>
      ) : null}

      {reason === 'unauthenticated' ? (
        <div className="mt-6">
          <FormAlert tone="info" title="请先登录">
            登录管理员账号后才能查看运营后台。
          </FormAlert>
        </div>
      ) : null}

      {/* 守卫明确判定「未登录」时不叠加「登录已失效」，避免首次访问被误报 */}
      {expired && reason !== 'unauthenticated' ? (
        <div className="mt-6">
          <FormAlert tone="warning" title="登录已失效">
            登录状态已失效，请重新登录后继续。
          </FormAlert>
        </div>
      ) : null}

      <Card className="mt-6">
        <Form onSubmit={handleSubmit}>
          {alert ? (
            <FormAlert tone={alert.tone} title={alert.title}>
              {alert.message}
            </FormAlert>
          ) : null}

          <Input
            label="管理员账号"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            error={fieldErrors.username}
          />

          <Input
            label="密码"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={fieldErrors.password}
          />

          <FormActions>
            <Button type="submit" fullWidth loading={login.isPending}>
              登录运营后台
            </Button>
          </FormActions>
        </Form>
      </Card>

      <p className="mt-6 text-sm text-ink-muted">
        不是管理员？
        <Link to="/login" className="text-accent underline underline-offset-4 hover:text-accent-strong">
          前往用户端登录
        </Link>
      </p>
    </Page>
  );
}
