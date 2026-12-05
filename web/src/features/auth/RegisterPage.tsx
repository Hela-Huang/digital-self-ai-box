import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { RegisterPayload } from '../../api/auth';
import { getFieldErrors, isApiError } from '../../api/client';
import {
  Button,
  Card,
  Form,
  FormActions,
  FormAlert,
  Input,
  Page,
  PageHeader,
  type InputTone,
} from '../../design';
import { describeAuthError, type AuthAlert } from './errors';
import { readRedirectTarget } from './navigation';
import { useAuth, useRegister } from './queries';
import {
  isPasswordValid,
  NICKNAME_MAX_LENGTH,
  PASSWORD_RULES,
  validateConfirmPassword,
  validateInviteCode,
  validateNickname,
  validatePassword,
  validateUsername,
} from './validation';

type FieldKey = 'username' | 'password' | 'confirmPassword' | 'inviteCode' | 'nickname';
type FieldErrors = Partial<Record<FieldKey, string>>;

/** 后端 `details.fields` 的字段路径 → 表单字段 */
const SERVER_FIELD_MAP: Record<string, FieldKey> = {
  username: 'username',
  password: 'password',
  invite_code: 'inviteCode',
  nickname: 'nickname',
};

function mapServerFields(fields: Record<string, string>): FieldErrors {
  const result: FieldErrors = {};
  for (const [key, message] of Object.entries(fields)) {
    const mapped = SERVER_FIELD_MAP[key];
    if (mapped) {
      result[mapped] = message;
    }
  }
  return result;
}

/** 密码规则实时校验：未满足红色、已满足绿色；尚未输入时保持中性 */
function PasswordRules({ value, showResult }: { value: string; showResult: boolean }) {
  return (
    <ul className="space-y-1">
      {PASSWORD_RULES.map((rule) => {
        const passed = rule.test(value);
        const tone = !showResult ? 'text-ink-faint' : passed ? 'text-success' : 'text-danger';
        return (
          <li key={rule.id} className={`flex items-start gap-2 ${tone}`}>
            <span aria-hidden="true" className="w-3 shrink-0 text-center">
              {showResult ? (passed ? '✓' : '✕') : '·'}
            </span>
            <span>{rule.label}</span>
            {showResult ? (
              <span className="sr-only">{passed ? '（已满足）' : '（未满足）'}</span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const register = useRegister();

  const [values, setValues] = useState({
    username: '',
    password: '',
    confirmPassword: '',
    inviteCode: '',
    nickname: '',
  });
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<AuthAlert | null>(null);

  const trimmedUsername = values.username.trim();
  const trimmedInviteCode = values.inviteCode.trim();
  const trimmedNickname = values.nickname.trim();

  const clientErrors: Record<FieldKey, string | null> = {
    username: validateUsername(trimmedUsername),
    password: validatePassword(values.password),
    confirmPassword: validateConfirmPassword(values.password, values.confirmPassword),
    inviteCode: validateInviteCode(trimmedInviteCode),
    nickname: validateNickname(trimmedNickname),
  };

  function updateValue(key: FieldKey, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
    setServerErrors((previous) => (previous[key] ? { ...previous, [key]: undefined } : previous));
  }

  function markTouched(key: FieldKey) {
    setTouched((previous) => (previous[key] ? previous : { ...previous, [key]: true }));
  }

  function visibleError(key: FieldKey): string | undefined {
    const showClientError =
      submitted ||
      touched[key] === true ||
      (key === 'confirmPassword' && values.confirmPassword.length > 0);
    const clientError = clientErrors[key];
    if (showClientError && clientError) {
      return clientError;
    }
    return serverErrors[key];
  }

  const passwordTone: InputTone =
    values.password.length === 0
      ? 'default'
      : isPasswordValid(values.password)
        ? 'success'
        : submitted
          ? 'danger'
          : 'default';

  const confirmTone: InputTone =
    values.confirmPassword.length === 0
      ? 'default'
      : values.confirmPassword === values.password
        ? 'success'
        : 'danger';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    setAlert(null);
    setServerErrors({});

    if (Object.values(clientErrors).some((message) => message !== null)) {
      return;
    }

    const payload: RegisterPayload = {
      username: trimmedUsername,
      password: values.password,
      invite_code: trimmedInviteCode,
    };
    if (trimmedNickname.length > 0) {
      payload.nickname = trimmedNickname;
    }

    register.mutate(payload, {
      onSuccess: () => {
        navigate(readRedirectTarget(location.state), { replace: true });
      },
      onError: (error) => {
        const nextServerErrors = mapServerFields(getFieldErrors(error));
        if (isApiError(error)) {
          if (error.code.startsWith('INVITE_')) {
            nextServerErrors.inviteCode = error.message;
          }
          if (error.code === 'USERNAME_TAKEN') {
            nextServerErrors.username = error.message;
          }
        }
        setServerErrors(nextServerErrors);

        const isInviteError = isApiError(error) && error.code.startsWith('INVITE_');
        const hasFieldError = Object.values(nextServerErrors).some((message) => Boolean(message));
        // 邀请码错误同时在表单顶部提示，确保不被忽略
        setAlert(
          hasFieldError && !isInviteError ? null : describeAuthError(error, '注册失败'),
        );
      },
    });
  }

  return (
    <Page>
      <PageHeader
        eyebrow="AI-Box · 信箱"
        title="注册"
        description="AI-Box 为邀请制，注册需要一枚有效邀请码。"
      />

      {auth.status === 'error' ? (
        <FormAlert tone="warning" title="无法确认登录状态">
          {auth.error?.message}
        </FormAlert>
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
            value={values.username}
            onChange={(event) => updateValue('username', event.target.value)}
            onBlur={() => markTouched('username')}
            error={visibleError('username')}
            tone={visibleError('username') ? 'danger' : 'default'}
            hint="3-20 位小写字母、数字或下划线，同时是你的公开主页标识"
          />

          <Input
            label="密码"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            value={values.password}
            onChange={(event) => updateValue('password', event.target.value)}
            onBlur={() => markTouched('password')}
            error={serverErrors.password}
            tone={passwordTone}
            hint={
              <PasswordRules
                value={values.password}
                showResult={submitted || values.password.length > 0}
              />
            }
          />

          <Input
            label="确认密码"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            value={values.confirmPassword}
            onChange={(event) => updateValue('confirmPassword', event.target.value)}
            onBlur={() => markTouched('confirmPassword')}
            error={visibleError('confirmPassword')}
            tone={confirmTone}
          />

          <Input
            label="邀请码"
            name="inviteCode"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            value={values.inviteCode}
            onChange={(event) => updateValue('inviteCode', event.target.value)}
            onBlur={() => markTouched('inviteCode')}
            error={visibleError('inviteCode')}
            tone={visibleError('inviteCode') ? 'danger' : 'default'}
            hint="由管理员发放，一枚邀请码只能使用一次"
          />

          <Input
            label="昵称（选填）"
            name="nickname"
            autoComplete="nickname"
            value={values.nickname}
            onChange={(event) => updateValue('nickname', event.target.value)}
            onBlur={() => markTouched('nickname')}
            error={visibleError('nickname')}
            tone={visibleError('nickname') ? 'danger' : 'default'}
            hint={`最多 ${NICKNAME_MAX_LENGTH} 字，留空则使用账号名`}
          />

          <FormActions>
            <Button type="submit" fullWidth loading={register.isPending}>
              注册并进入信箱
            </Button>
          </FormActions>
        </Form>
      </Card>

      <p className="mt-6 text-sm text-ink-muted">
        已有账号？
        <Link
          to="/login"
          state={location.state}
          className="text-accent underline underline-offset-4 hover:text-accent-strong"
        >
          去登录
        </Link>
      </p>
    </Page>
  );
}
