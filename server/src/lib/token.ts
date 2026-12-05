import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 登录态 Token：`<base64url(payload)>.<base64url(HMAC-SHA256)>`。
 * payload 含 sub（用户 ID）、role、exp（Unix 秒）。无状态，服务端不落库。
 */
export interface TokenPayload {
  sub: string;
  role: string;
  /** 过期时间，Unix 秒 */
  exp: number;
}

function sign(body: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

export function signToken(payload: TokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body, secret).toString('base64url')}`;
}

/** 校验签名与有效期；签名不匹配、格式非法或已过期均返回 null */
export function verifyToken(token: string, secret: string, nowMs: number = Date.now()): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [body, signature] = parts as [string, string];
  if (body.length === 0 || signature.length === 0) return null;

  const provided = Buffer.from(signature, 'base64url');
  const expected = sign(body, secret);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const { sub, role, exp } = parsed as Record<string, unknown>;
  if (typeof sub !== 'string' || typeof role !== 'string' || typeof exp !== 'number') return null;
  if (!Number.isFinite(exp) || exp * 1000 <= nowMs) return null;

  return { sub, role, exp };
}
