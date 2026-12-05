import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { getFieldErrors } from '../../api/client';
import { Button, Card, Form, FormActions, FormAlert, Input, Page, PageHeader } from '../../design';
import { describeAuthError, type AuthAlert } from './errors';
import { readRedirectTarget } from './navigation';
import { useAuth, useLogin } from './queries';
import { useSessionExpired } from './session';

interface LoginFieldErrors {
  username?: string;
  password?: string;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const login = useLogin();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [alert, setAlert] = useState<AuthAlert | null>(null);

  const target = readRedirectTarget(location.state);
  // 由 401 统一处理跳转过来时，明确提示登录态已失效
  const expired = useSessionExpired();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAlert(null);

    // 登录只校验非空，凭证是否正确由后端裁决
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
        onSuccess: () => {
          navigate(target, { replace: true });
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
        eyebrow="AI-Box · 信箱"
        title="登录"
        description="凭账号与密码进入你的信箱。"
      />

      {auth.status === 'error' ? (
        <FormAlert tone="warning" title="无法确认登录状态">
          {auth.error?.message}
        </FormAlert>
      ) : null}

      {expired ? (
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
            label="账号"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            error={fieldErrors.username}
            hint="注册时填写的用户名"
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
              登录
            </Button>
          </FormActions>
        </Form>
      </Card>

      <p className="mt-6 text-sm text-ink-muted">
        还没有账号？
        <Link
          to="/register"
          state={location.state}
          className="text-accent underline underline-offset-4 hover:text-accent-strong"
        >
          凭邀请码注册
        </Link>
      </p>
    </Page>
  );
}
