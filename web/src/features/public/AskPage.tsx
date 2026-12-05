import { useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { getFieldErrors, isApiError } from '../../api/client';
import { QUESTION_CONTENT_MAX_LENGTH, type CreatedQuestion } from '../../api/questions';
import {
  Button,
  Card,
  ErrorStatus,
  Form,
  FormActions,
  FormAlert,
  LoadingStatus,
  Page,
  PageHeader,
  Textarea,
} from '../../design';
import { describeQuestionError, isNotFoundError, type QuestionAlert } from './errors';
import { ProfileNotFound } from './ProfileNotFound';
import { useCreateQuestion, usePublicProfile } from './queries';

interface DraftKey {
  /** 草稿指纹：内容与匿名开关都相同才算同一份草稿 */
  fingerprint: string;
  key: string;
}

function AskForm({ username }: { username: string }) {
  const profileQuery = usePublicProfile(username);
  const submit = useCreateQuestion();

  const [content, setContent] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [alert, setAlert] = useState<QuestionAlert | null>(null);
  const [submitted, setSubmitted] = useState<CreatedQuestion | null>(null);
  const draftRef = useRef<DraftKey | null>(null);

  const trimmed = content.trim();
  const tooLong = trimmed.length > QUESTION_CONTENT_MAX_LENGTH;
  const contentError = tooLong ? `问题最多 ${QUESTION_CONTENT_MAX_LENGTH} 字` : fieldError;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAlert(null);

    if (trimmed.length === 0) {
      setFieldError('请输入问题');
      return;
    }
    if (tooLong) {
      setFieldError(`问题最多 ${QUESTION_CONTENT_MAX_LENGTH} 字`);
      return;
    }
    setFieldError(undefined);

    // 同一份草稿重复提交沿用同一个幂等键；草稿变了才换新键
    const fingerprint = `${trimmed}\u0000${isAnonymous}`;
    let draft = draftRef.current;
    if (draft === null || draft.fingerprint !== fingerprint) {
      draft = { fingerprint, key: crypto.randomUUID() };
      draftRef.current = draft;
    }

    submit.mutate(
      {
        ownerUsername: username,
        content: trimmed,
        isAnonymous,
        idempotencyKey: draft.key,
      },
      {
        onSuccess: (question) => {
          // 成功后重置幂等键，下一次提交视为新问题
          draftRef.current = null;
          setSubmitted(question);
        },
        onError: (error) => {
          // 失败时保留用户输入，只更新错误提示
          const fields = getFieldErrors(error);
          const nextFieldError = fields.content ?? fields.owner_username;
          setFieldError(nextFieldError);
          setAlert(nextFieldError ? null : describeQuestionError(error));
        },
      },
    );
  }

  function handleAskAnother() {
    draftRef.current = null;
    setContent('');
    setIsAnonymous(false);
    setFieldError(undefined);
    setAlert(null);
    setSubmitted(null);
  }

  if (profileQuery.isPending) {
    return (
      <Page>
        <LoadingStatus label="正在载入提问箱…" />
      </Page>
    );
  }

  if (profileQuery.isError) {
    if (isNotFoundError(profileQuery.error)) {
      return <ProfileNotFound username={username} />;
    }
    return (
      <Page>
        <PageHeader eyebrow="信箱 · 提问" title="提问" />
        <div className="mt-6">
          <ErrorStatus
            title="提问箱加载失败"
            message={isApiError(profileQuery.error) ? profileQuery.error.message : '请稍后重试。'}
            onRetry={() => void profileQuery.refetch()}
            retrying={profileQuery.isFetching}
          />
        </div>
      </Page>
    );
  }

  const profile = profileQuery.data;
  const name = profile.nickname.trim() || profile.username;
  const profilePath = `/u/${encodeURIComponent(profile.username)}`;

  if (submitted) {
    return (
      <Page>
        <PageHeader
          eyebrow="信箱 · 提问"
          title="问题已送达"
          description={`已经放进 ${name} 的提问箱。`}
        />

        <Card className="mt-6" role="status" aria-live="polite">
          <p className="text-sm text-ink-muted">
            AI 分身会先起草回答，由 {name} 审核确认后才会公开。
          </p>
          <p className="mt-4 whitespace-pre-wrap break-words border-l-2 border-line-strong pl-3 text-base text-ink">
            {submitted.content}
          </p>
          <p className="mt-3 text-xs text-ink-faint">
            {submitted.is_anonymous
              ? '匿名提问：对方与公开主页都不会显示你的身份。'
              : '实名提问：对方能看到你的账号。'}
          </p>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button variant="secondary" onClick={handleAskAnother}>
              再问一个问题
            </Button>
            <Link
              to={profilePath}
              className="text-sm text-accent underline underline-offset-4 hover:text-accent-strong"
            >
              返回 {name} 的主页
            </Link>
          </div>
        </Card>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="信箱 · 提问"
        title={`向 ${name} 提问`}
        description="写下你想问的问题，提交后会进入 TA 的提问箱。"
      />

      <Card className="mt-6">
        <Form onSubmit={handleSubmit}>
          {alert ? (
            <FormAlert tone={alert.tone} title={alert.title}>
              {alert.message}
            </FormAlert>
          ) : null}

          <Textarea
            label="你的问题"
            name="content"
            rows={6}
            required
            value={content}
            disabled={submit.isPending}
            onChange={(event) => {
              setContent(event.target.value);
              if (fieldError) {
                setFieldError(undefined);
              }
            }}
            placeholder={`想问 ${name} 什么？`}
            error={contentError}
            hint={
              <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span>最多 {QUESTION_CONTENT_MAX_LENGTH} 字，首尾空白不计。</span>
                <span>
                  {trimmed.length} / {QUESTION_CONTENT_MAX_LENGTH}
                </span>
              </span>
            }
          />

          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              name="is_anonymous"
              checked={isAnonymous}
              disabled={submit.isPending}
              onChange={(event) => setIsAnonymous(event.target.checked)}
              className="mt-1 size-4 shrink-0 accent-accent"
            />
            <span className="text-sm text-ink">
              匿名提问
              <span className="mt-1 block text-sm text-ink-faint">
                对方与公开主页都不会显示你的身份。
              </span>
            </span>
          </label>

          <FormActions>
            <Button type="submit" fullWidth loading={submit.isPending}>
              {submit.isError ? '重试提交' : '提交问题'}
            </Button>
          </FormActions>
        </Form>
      </Card>

      <p className="mt-6 text-sm text-ink-muted">
        <Link
          to={profilePath}
          className="text-accent underline underline-offset-4 hover:text-accent-strong"
        >
          返回 {name} 的主页
        </Link>
      </p>
    </Page>
  );
}

/** 提问页 `/u/:username/ask`：需登录，由路由守卫引导登录并保留来源地址 */
export function AskPage() {
  const params = useParams();
  const username = params.username ?? '';
  // 用户名变化时重置草稿与幂等键
  return <AskForm key={username} username={username} />;
}
