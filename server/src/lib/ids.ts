import { randomBytes } from 'node:crypto';

/**
 * 生成带业务前缀的随机 ID，例如 `usr_4f2c…`、`inv_9ab1…`、`msg_7d3e…`。
 * 前缀可带或不带下划线，统一补齐一个下划线分隔符。
 */
export function newId(prefix: string, bytes = 8): string {
  const normalized = prefix.endsWith('_') ? prefix.slice(0, -1) : prefix;
  return `${normalized}_${randomBytes(bytes).toString('hex')}`;
}

/** 请求 ID：客户端未透传 X-Request-Id 时由服务端生成 */
export function newRequestId(): string {
  return newId('req');
}
