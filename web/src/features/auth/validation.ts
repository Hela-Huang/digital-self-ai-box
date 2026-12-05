/**
 * 注册表单的校验规则，与后端 `server/src/lib/schemas.ts` 保持一致。
 * 后端是最终裁决方，这里只负责实时提示与减少无效请求。
 */

export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const NICKNAME_MAX_LENGTH = 30;

export interface PasswordRule {
  id: string;
  label: string;
  test: (value: string) => boolean;
}

export const PASSWORD_RULES: PasswordRule[] = [
  {
    id: 'length',
    label: `至少 ${PASSWORD_MIN_LENGTH} 位`,
    test: (value) => value.length >= PASSWORD_MIN_LENGTH,
  },
  { id: 'letter', label: '包含字母', test: (value) => /[A-Za-z]/.test(value) },
  { id: 'digit', label: '包含数字', test: (value) => /[0-9]/.test(value) },
];

export function isPasswordValid(value: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(value));
}

/** 返回错误文案，合法时返回 null */
export function validateUsername(value: string): string | null {
  if (value.length === 0) {
    return '请输入用户名';
  }
  if (!USERNAME_PATTERN.test(value)) {
    return '用户名需为 3-20 位小写字母、数字或下划线';
  }
  return null;
}

export function validatePassword(value: string): string | null {
  if (value.length === 0) {
    return '请输入密码';
  }
  return isPasswordValid(value) ? null : '密码需至少 8 位且同时包含字母与数字';
}

export function validateConfirmPassword(password: string, confirmPassword: string): string | null {
  if (confirmPassword.length === 0) {
    return '请再次输入密码';
  }
  return confirmPassword === password ? null : '两次输入的密码不一致';
}

export function validateInviteCode(value: string): string | null {
  return value.length === 0 ? '请输入邀请码' : null;
}

export function validateNickname(value: string): string | null {
  if (value.length === 0) {
    return null;
  }
  return value.length > NICKNAME_MAX_LENGTH ? `昵称最多 ${NICKNAME_MAX_LENGTH} 字` : null;
}
