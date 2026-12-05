import { Link } from 'react-router';
import { ErrorStatus, ForbiddenStatus } from '../../../design';
import { errorMessage, isAuthRequiredError, isForbiddenError } from '../errors';

export interface QueryErrorStateProps {
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  /** 加载失败时的标题 */
  title?: string;
}

/** 列表加载失败的统一呈现：区分无权限（403）、登录失效（401）与其他失败 */
export function QueryErrorState({
  error,
  onRetry,
  retrying = false,
  title = '列表加载失败',
}: QueryErrorStateProps) {
  if (isForbiddenError(error)) {
    return (
      <ForbiddenStatus
        title="无权限访问运营后台"
        message="当前账号不是管理员，无法查看这部分内容。"
        action={
          <Link
            to="/admin/login"
            className="text-sm text-accent underline underline-offset-4 hover:text-accent-strong"
          >
            前往管理端登录
          </Link>
        }
      />
    );
  }

  if (isAuthRequiredError(error)) {
    return (
      <ErrorStatus
        title="登录已失效"
        message="请重新登录管理端后继续。"
        onRetry={onRetry}
        retryLabel="重试"
        retrying={retrying}
      />
    );
  }

  return (
    <ErrorStatus
      title={title}
      message={errorMessage(error)}
      onRetry={onRetry}
      retrying={retrying}
    />
  );
}
